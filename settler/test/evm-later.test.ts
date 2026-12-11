// The later messages of the EVM multi-step schemes, as x402's own resource-server code sends them, through the
// settler's /verify and /settle over HTTP: auth-capture's capture, void and refund (x402's lifecycle manager, and the
// hold's own payload the resource server stamps after its handler), and batch settlement's claim and settle (x402's
// channel manager). Every message is built and signed by the stock @x402/evm 2.31.0 client, server scheme and manager;
// the settler is the resource server's only facilitator. Beside each accepted message, its refused twin.
//
// Chain: the stub of evm-node.ts, which runs no EVM. The escrow's `paymentState` and the channel contract's `channels`
// and `receivers` are folded from the transactions the stub received, so the classes' reads of the state move as the
// contracts' would. No contract rule is checked here: the stub shows what the settler sent, not that it would execute.
// The escrow's events are the escrow's own: each is built from the call the stub received after the logs the real
// escrow's bytecode emitted for the same calls (test/fixtures/base-sepolia-escrow-logs.json), and the first test
// below holds the builder to those recorded logs byte for byte.
import { readFileSync } from "node:fs";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import {
  AUTH_CAPTURE_ESCROW_ADDRESS,
  BATCH_SETTLEMENT_ADDRESS,
  EIP3009_TOKEN_COLLECTOR_ADDRESS,
  ERC3009_DEPOSIT_COLLECTOR_ADDRESS,
  PERMIT2_TOKEN_COLLECTOR_ADDRESS,
} from "@x402/evm";
import { AuthCaptureEvmScheme as AuthCaptureClient } from "@x402/evm/auth-capture/client";
import { AuthCaptureEvmScheme as AuthCaptureServer } from "@x402/evm/auth-capture/server";
import { InMemoryAuthCaptureDelegatedAuthStorage } from "@x402/evm/auth-capture/facilitator";
import { batchSettlementABI } from "@x402/evm/batch-settlement";
import { BatchSettlementEvmScheme as BatchClient, computeChannelId } from "@x402/evm/batch-settlement/client";
import { BatchSettlementEvmScheme as BatchServer } from "@x402/evm/batch-settlement/server";
import { bytesToHex, createPublicClient, http, hashTypedData, hexToBytes, serializeSignature, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, parseAbiParameters, parseTransaction, toFunctionSelector, toHex, type Hex } from "viem";
import { privateKeyToAccount, toAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTHORIZATION_USED_TOPIC, chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import { evmModules } from "../src/modules/evm/index.js";
import type { Stub } from "./support.js";

/**
 * A step awaited before the record's next naming write reaches the store, once; where it throws, the write never
 * reaches the store and the call fails, as a store call that errs does.
 */
const naming = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined }));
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

/**
 * The position at issue every hold's option here states: the stub chain's head before anything is sent, block 1000, and
 * its hash as the stub names it. The escrow's events for a later message are read from it.
 */
const ISSUED = { number: "1000", hash: keccak256(`0x${(1000).toString(16).padStart(64, "0")}`) };

/**
 * The requirements as the caller gives them to the settler: with the hold option's position at issue, which x402's
 * lifecycle manager does not carry into a later message's requirements, as a caller that keeps the hold's option adds it.
 */
const withIssued = (q: PaymentRequirements): PaymentRequirements =>
  q.scheme !== "auth-capture" || q.extra?.["legalContextPosition"] !== undefined ? q : { ...q, extra: { ...q.extra, legalContextPosition: ISSUED } };

/** The settler as x402's resource server takes a facilitator, each /settle it is given kept as sent. */
function facilitatorOf(s: Settler, settled: { payload: PaymentPayload; requirements: PaymentRequirements }[], keep = false) {
  return {
    getSupported: () => s.supported(),
    verify: (p: PaymentPayload, q: PaymentRequirements) => s.verify(p, withIssued(q)),
    settle: (p: PaymentPayload, given: PaymentRequirements) => {
      const q = withIssued(given);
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

  it("emits the escrow's own logs: for each call recorded from the escrow's bytecode, its event byte for byte", () => {
    expect(hashOf(RECORDED.steps[0]!.input, RECORDED.chainId, RECORDED.escrow)).toBe(RECORDED.paymentInfoHash);
    RECORDED.steps.forEach((step, i) => {
      const before = fold(RECORDED.steps.slice(0, i).map((x) => x.input));
      const built = eventOf(step.name, step.input, before.capturable, RECORDED.escrow);
      expect(step.logs).toHaveLength(1);
      expect(built).toEqual({ address: step.logs[0]!.address.toLowerCase(), topics: step.logs[0]!.topics, data: step.logs[0]!.data });
    });
  });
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
      extra: { captureDeadlineSeconds: 3600, refundDeadlineSeconds: 7200, feeRecipient, minFeeBps: 0, maxFeeBps: 100, legalContextPosition: ISSUED, ...extra },
    } as never);
    const signed = await new AuthCaptureClient(payer as never).createPaymentPayload(2, requirements as never);
    const payment = { x402Version: 2, accepted: requirements!, payload: signed.payload } as PaymentPayload;
    const settle = (phase: "before-handler" | "after-handler") =>
      server.settlePayment(payment, requirements!, undefined, undefined, undefined, phase as never) as Promise<{ success: boolean }>;
    return { scheme, server, requirements: requirements!, payment, settle };
  }

  it("settles the lifecycle manager's capture, void and refund after the hold, each once, and sends nothing for a repeat or a capture its authorizer did not sign", async () => {
    const s = await escrowSettler({ refundFunding: true });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    const [stored] = await r.scheme.getStorage().list();
    const manager = r.scheme.createLifecycleManager(facilitatorOf(s, settled) as never);

    const captured = await manager.capture(stored!.paymentInfoHash, { amount: "400000" });
    expect(captured).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
    expect(calls()).toEqual(["authorize", "capture"]);
    const capture = settled.at(-1)!;
    expect((capture.payload.payload as { type: string }).type).toBe("capture");

    // The same capture again is answered from its row, and nothing is sent.
    expect(await s.settle(capture.payload, capture.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    // A capture for more than its receiver authorizer signed: the class refuses it, and nothing is sent. The escrow's
    // events, read from the position at issue the hold's option states, show the capture before it consumed the amounts
    // it expects: refused naming that capture.
    const more = { ...capture.payload, payload: { ...(capture.payload.payload as object), amount: "500000" } } as PaymentPayload;
    const refused = await s.settle(more, capture.requirements);
    expect(refused).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: captured.transaction });
    expect(calls()).toEqual(["authorize", "capture"]);

    expect(await manager.voidPayment(stored!.paymentInfoHash)).toMatchObject({ success: true });
    expect(await manager.refund(stored!.paymentInfoHash, { amount: "100000" })).toMatchObject({ success: true });
    expect(calls()).toEqual(["authorize", "capture", "void", "refund"]);
    // The hold by its payer's ERC-3009 nonce; each later message by the digest of what it carries, the capture its
    // authorizer did not sign among them, final as consumed, as the chain shows it.
    const rows = await s.rows();
    expect(rows.map((x) => [JSON.parse(x.key)[0], x.final])).toEqual([
      ["single-use", true],
      ["digest", true],
      ["digest", true],
      ["digest", true],
      ["digest", true],
    ]);
    expect((await s.claims()).map((c) => c.outcome)).toContain("instrument-consumed");
  });

  for (const step of ["capture", "refund"] as const) {
    it(`sends one ${step} where the same signed ${step} arrives at once spelt three ways`, async () => {
      const s = await escrowSettler({ refundFunding: true });
      const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
      const r = await route(s, { captureMode: "deferred" }, settled);
      expect(await r.settle("before-handler")).toMatchObject({ success: true });
      const [stored] = await r.scheme.getStorage().list();
      if (step === "refund") {
        expect(await r.scheme.createLifecycleManager(facilitatorOf(s, settled) as never).capture(stored!.paymentInfoHash, { amount: "400000" })).toMatchObject({ success: true });
      }
      const kept = r.scheme.createLifecycleManager(facilitatorOf(s, settled, true) as never);
      await (step === "capture" ? kept.capture(stored!.paymentInfoHash, { amount: "400000" }) : kept.refund(stored!.paymentInfoHash, { amount: "100000" })).catch(() => undefined);
      const m = settled.at(-1)!;
      expect((m.payload.payload as { type: string }).type).toBe(step);
      // Spelt otherwise at its top level, and inside its `paymentInfo`, whose members the escrow's hash fixes.
      const body = m.payload.payload as { paymentInfo: Record<string, unknown> };
      const inside = { ...m.payload, payload: { ...body, paymentInfo: { ...body.paymentInfo, note: "inside" } } } as PaymentPayload;
      const answers = await Promise.all([s.settle(m.payload, m.requirements), s.settle(respelt(m.payload), m.requirements), s.settle(inside, m.requirements)]);
      expect(answers.filter((a) => a.success)).toHaveLength(1);
      expect(calls()).toEqual(step === "capture" ? ["authorize", "capture"] : ["authorize", "capture", "refund"]);
    });
  }

  it("sends one capture where the same signed capture comes again with its amount spelt as x402's class reads it, while the node still shows the escrow before the first", async () => {
    const s = await escrowSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    const [stored] = await r.scheme.getStorage().list();
    const kept = r.scheme.createLifecycleManager(facilitatorOf(s, settled, true) as never);
    await kept.capture(stored!.paymentInfoHash, { amount: "400000" }).catch(() => undefined);
    const m = settled.at(-1)!;
    expect((m.payload.payload as { amount: string }).amount).toBe("400000");
    // The node lags: its reads show the escrow as the hold left it, whatever is sent after.
    shown = chain.sent.length;
    const spelt = (amount: unknown) => ({ ...m.payload, payload: { ...(m.payload.payload as object), amount } }) as PaymentPayload;
    // Each spelling is the capture its receiver authorizer signed: the class's verify takes it.
    for (const amount of [" 400000", "+400000", "0x61a80"]) {
      expect(await s.verify(spelt(amount), m.requirements)).toMatchObject({ isValid: true });
    }
    expect(await s.settle(m.payload, m.requirements)).toMatchObject({ success: true });
    for (const amount of [" 400000", "+400000", "0x61a80"]) {
      expect(await s.settle(spelt(amount), m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    }
    expect(calls()).toEqual(["authorize", "capture"]);
  });

  it("refuses the refund the settler's own key would fund where the operator gave its class no refund funding", async () => {
    const s = await escrowSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    const [stored] = await r.scheme.getStorage().list();
    const manager = r.scheme.createLifecycleManager(facilitatorOf(s, settled) as never);
    expect(await manager.capture(stored!.paymentInfoHash, { amount: "400000" })).toMatchObject({ success: true });
    await manager.refund(stored!.paymentInfoHash, { amount: "100000" }).catch(() => undefined);
    const refund = settled.at(-1)!;
    expect((refund.payload.payload as { type: string }).type).toBe("refund");
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "invalid_auth_capture_evm_refund_funding_unavailable" });
    expect(calls()).toEqual(["authorize", "capture"]);
  });

  it("settles the capture the resource server sends after its handler on the default route, the hold's payload stamped `capture`, as its own row", async () => {
    const s = await escrowSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, {}, settled);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    expect(await r.settle("after-handler")).toMatchObject({ success: true });
    expect(calls()).toEqual(["authorize", "capture"]);
    const stamped = settled.at(-1)!.payload.payload as Record<string, unknown>;
    expect(stamped["type"]).toBe("capture");
    expect(stamped["authorization"]).toBeDefined();
    expect((await s.rows()).map((x) => [JSON.parse(x.key)[0], x.final])).toEqual([
      ["single-use", true],
      ["digest", true],
    ]);
  });

  it("still refuses the hold presented again without a type: its row, by the payer's nonce, is final", async () => {
    const s = await escrowSettler();
    const r = await route(s, {}, []);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    expect(await s.settle(r.payment, r.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    expect(calls()).toEqual(["authorize"]);
  });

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

  it("sends the hold (authorize) once where the node took its first send unmined and the answer to the send was lost, and the hold is settled again past each hold", async () => {
    const s = await escrowSettler({ refundFunding: true });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    // The node takes the hold's send and holds it unmined, and the answer naming it never comes back: the row names none.
    chain.withhold = true;
    sendFault = "lost";
    const first = await r.settle("before-handler");
    expect(first.success).not.toBe(true);
    expect(calls()).toEqual(["authorize"]);
    const held = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.authorize))!.hash;
    const m = settled.at(-1)!;
    try {
      for (let i = 0; i < 3; i++) {
        vi.setSystemTime(Date.now() + 6_000);
        const again = await s.settle(m.payload, m.requirements);
        expect(again.success).not.toBe(true);
        // Nothing more is sent while the node holds a transaction of the key: no second authorize, at any nonce.
        expect(calls()).toEqual(["authorize"]);
      }
    } finally {
      vi.useRealTimers();
    }
    chain.withhold = false;
    const after = await s.settle(m.payload, m.requirements);
    expect(after.success === true || after.errorReason === "invalid_transaction_state").toBe(true);
    expect(after.transaction).toBe(held);
    expect(calls()).toEqual(["authorize"]);
  }, 40_000);

  it("sends the hold (authorize) once where the node holds its first send unmined and the hold is settled again past each hold, and answers each repeat pending naming it", async () => {
    const s = await escrowSettler({ refundFunding: true });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    // The node takes the hold's send and holds it unmined: no receipt, found by hash with no block.
    chain.withhold = true;
    const first = await r.settle("before-handler");
    expect(first.success).not.toBe(true);
    expect(calls()).toEqual(["authorize"]);
    const held = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.authorize))!.hash;
    const m = settled.at(-1)!;
    try {
      for (let i = 0; i < 3; i++) {
        // Past the claim's hold: each repeat takes the claim again.
        vi.setSystemTime(Date.now() + 6_000);
        expect(await s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held });
        // Nothing more is sent while the node holds the first: no second authorize, at any nonce.
        expect(calls()).toEqual(["authorize"]);
      }
    } finally {
      vi.useRealTimers();
    }
    // Once the node mines it, the repeat names it.
    chain.withhold = false;
    const after = await s.settle(m.payload, m.requirements);
    expect(after.success === true || after.errorReason === "invalid_transaction_state").toBe(true);
    expect(after.transaction).toBe(held);
    expect(calls()).toEqual(["authorize"]);
  }, 40_000);

  for (const step of ["capture", "void", "refund"] as const) {
    it(`sends the manager's ${step} again where its first send never reached the node, and it lands once`, async () => {
      const h = await held(step);
      sendFault = "throws";
      const first = await h.send();
      expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
      expect(calls()).toEqual(h.before);
      const m = h.settled.at(-1)!;
      // The stock manager sends the identical message again: the escrow's state still stands as it expects, and the
      // gas key has nothing unmined, so the settler sends it.
      const again = await h.send();
      expect(JSON.stringify(h.settled.at(-1)!)).toBe(JSON.stringify(m));
      expect(again).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
      expect(calls()).toEqual([...h.before, step]);
      // And once landed, the same message is answered from its row, and nothing more is sent.
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: again.transaction });
      expect(calls()).toEqual([...h.before, step]);
    });

    it(`answers the manager's ${step} whose send's answer was lost success, by the escrow's event in the receipt of the transaction it named, and never sends it again`, async () => {
      const h = await held(step);
      sendFault = "lost";
      const first = await h.send();
      const landed = chain.sent.at(-1)!.hash;
      expect(calls()).toEqual([...h.before, step]);
      expect(first).toMatchObject({ success: true, transaction: landed });
      const m = h.settled.at(-1)!;
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: landed });
      expect(calls()).toEqual([...h.before, step]);
    });

    it(`answers the manager's ${step} the escrow reverted final, naming it, and never sends it again`, async () => {
      const h = await held(step);
      revertNext = step;
      const first = await h.send();
      const reverted = chain.sent.at(-1)!.hash;
      expect(first).toMatchObject({ success: false, errorReason: "invalid_auth_capture_evm_transaction_reverted", transaction: reverted });
      const m = h.settled.at(-1)!;
      for (let i = 0; i < 2; i++) {
        expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: reverted });
      }
      expect(calls()).toEqual([...h.before, step]);
    });
  }

  for (const step of ["capture", "void", "refund"] as const) {
    it(`sends the manager's ${step} signed again, by a receiver authorizer that does not sign deterministically, where its first send never reached the node, and it lands once`, async () => {
      const h = await held(step, reSigning);
      sendFault = "throws";
      expect(await h.send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
      const m = h.settled.at(-1)!;
      // The manager signs the same message again: another signature, the same message.
      const again = await h.send();
      const m2 = h.settled.at(-1)!;
      expect((m2.payload.payload as Record<string, unknown>)["authorizerSignature"]).not.toBe((m.payload.payload as Record<string, unknown>)["authorizerSignature"]);
      expect(again).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
      expect(calls()).toEqual([...h.before, step]);
      // Either signature of the message, after it landed: answered from its row, and nothing more is sent.
      for (const x of [m, m2]) {
        expect(await h.s.settle(x.payload, x.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: again.transaction });
      }
      expect(calls()).toEqual([...h.before, step]);
    });
  }

  it("answers the manager's capture signed again success, naming the capture that landed, where the node held its first send unmined and the answer was lost", async () => {
    const h = await held("capture", reSigning);
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    const sent = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    // While the node holds it, the message signed again is pending, and nothing more is sent.
    expect(await h.send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(calls()).toEqual([...h.before, "capture"]);
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    expect(await h.send()).toMatchObject({ success: true, transaction: sent });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("leaves the row of a capture whose answer was lost to it, and answers it success once mined, where a copy with other fee terms its receiver authorizer did not sign comes first", async () => {
    const h = await held("capture");
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    const sent = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    // The same capture with its fee paid to the seller instead: a message the receiver authorizer never signed.
    const altered = { ...m.payload, payload: { ...(m.payload.payload as object), feeReceiver: payTo } } as PaymentPayload;
    const copy = await h.s.settle(altered, m.requirements);
    expect(copy.success).toBe(false);
    expect(calls()).toEqual([...h.before, "capture"]);
    // The capture's own row is untouched: its repeat is its success, naming what landed.
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: sent });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  for (const at of ["sign", "send"] as const) {
    it(`sends one capture where a resend's hold lapses before it ${at === "sign" ? "signs" : "sends what it signed and named"}, and another resend takes the claim meanwhile`, async () => {
      const h = await held("capture");
      chain.nonces = true;
      // The first send fails before it is signed (nothing is named, so each resend takes its nonce afresh), or after it
      // is signed and named, before it reaches the node.
      sendFault = at === "sign" ? "unsigned" : "throws";
      // Unsigned, nothing is named and the class's own failure is the answer; named and not sent, it is pending.
      expect(await h.send()).toMatchObject(at === "sign" ? { success: false, transaction: "" } : { success: false, errorReason: "settlement_pending" });
      const m = h.settled.at(-1)!;
      let open!: () => void;
      gate = { at, open: new Promise<void>((r) => (open = r)) };
      // A takes the claim and waits at its gas key; its hold (settleWaitMs, 5 s) lapses; B takes the claim and sends.
      // Once B's send reached the node, and before B's settle goes on, A goes on, and B waits for A's answer.
      const a = h.s.settle(m.payload, m.requirements);
      await new Promise((r) => setTimeout(r, 6_000));
      onSent = async () => {
        open();
        await Promise.race([a, new Promise((r) => setTimeout(r, 3_000))]);
      };
      const b = await h.s.settle(m.payload, m.requirements);
      const first = await a;
      expect(calls()).toEqual([...h.before, "capture"]);
      const landed = chain.sent.at(-1)!.hash;
      const won = [first, b].filter((x) => x.success);
      expect(won).toHaveLength(1);
      expect(won[0]).toMatchObject({ success: true, transaction: landed, network: NETWORK });
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: landed });
      expect(calls()).toEqual([...h.before, "capture"]);
    }, 30_000);
  }

  it("keeps a resend's hold where a settle whose hold it took ends its own attempt, so a third settle watches the one that holds the claim", async () => {
    const h = await held("capture");
    chain.nonces = true;
    // The first send fails before it is signed: the row names nothing.
    sendFault = "unsigned";
    expect(await h.send()).toMatchObject({ success: false, transaction: "" });
    const m = h.settled.at(-1)!;
    // A takes the claim and waits before it signs; its hold lapses.
    let openA!: () => void;
    gate = { at: "sign", open: new Promise<void>((r) => (openA = r)) };
    const a = h.s.settle(m.payload, m.requirements);
    await new Promise((r) => setTimeout(r, 6_000));
    // B takes the claim from A and waits before it signs.
    let openB!: () => void;
    gate = { at: "sign", open: new Promise<void>((r) => (openB = r)) };
    const b = h.s.settle(m.payload, m.requirements);
    while (gate !== undefined) await new Promise((r) => setTimeout(r, 50));
    // A goes on: its naming is refused, and its attempt ends, releasing a claim it no longer holds.
    openA();
    expect(await a).toMatchObject({ success: false });
    // C comes while B still holds the claim: it watches B, and B sends.
    const c = h.s.settle(m.payload, m.requirements);
    setTimeout(() => openB(), 500);
    const [bAnswer, cAnswer] = await Promise.all([b, c]);
    const landed = chain.sent.at(-1)!.hash;
    expect(bAnswer).toMatchObject({ success: true, transaction: landed });
    expect(cAnswer).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 30_000);

  it("sends one capture where an earlier settle's named send reaches the node and is mined while a resend reads what became of it", async () => {
    const h = await held("capture");
    chain.nonces = true;
    sendFault = "unsigned";
    expect(await h.send()).toMatchObject({ success: false, transaction: "" });
    const m = h.settled.at(-1)!;
    let open!: () => void;
    gate = { at: "send", open: new Promise<void>((r) => (open = r)) };
    let reached!: () => void;
    const aReached = new Promise<void>((r) => (reached = r));
    // A signs and names its capture, and its send waits; its hold lapses.
    const a = h.s.settle(m.payload, m.requirements);
    await new Promise((r) => setTimeout(r, 6_000));
    // B takes the claim; at B's first lookup of A's transaction by its hash, A's send reaches the node and is mined.
    let armed = true;
    chain.hook = async (method, params) => {
      if (armed && method === "eth_getTransactionByHash") {
        armed = false;
        onSent = async () => {
          reached();
          await new Promise((r) => setTimeout(r, 3_000));
        };
        open();
        await aReached;
      }
    };
    const b = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    await a;
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(b.success === true || b.errorReason === "settlement_pending" || b.errorReason === "invalid_transaction_state").toBe(true);
  }, 30_000);

  it("never signs a capture again where a stale settle marked never named the same bytes another settle named and sent, which landed while the node's lookups and amounts are behind", async () => {
    const h = await held("capture");
    chain.nonces = true;
    // The first send fails before it is signed: the row names nothing, and the claim stays.
    sendFault = "unsigned";
    expect(await h.send()).toMatchObject({ success: false, transaction: "" });
    const m = h.settled.at(-1)!;
    const before = chain.sent.length;
    // A takes the claim and signs the capture at the key's next nonce. Before A marks it, A's hold lapses and B takes the
    // claim: B signs the same call at the same nonce with the same fees, the same bytes, names them, and sends them. The
    // node mines them; its lookups by hash no longer find them, and its amounts at `latest` are those before them. Only
    // then does A go on: it marks those bytes never named, keeps and lists them, and the fence refuses its naming.
    let b: Promise<unknown> | undefined;
    afterSign = async () => {
      vi.setSystemTime(Date.now() + 6_000);
      onSent = async () => {
        const landed = chain.sent.at(-1)!.hash;
        chain.forgets = new Set([landed]);
        shown = before;
      };
      b = h.s.settle(m.payload, m.requirements);
      await b;
    };
    let a: Awaited<ReturnType<typeof h.s.settle>>;
    try {
      a = await h.s.settle(m.payload, m.requirements);
    } finally {
      vi.useRealTimers();
    }
    expect(b).toBeDefined();
    // B took the claim and named its capture: A, its naming refused by the fence, reads the row again and answers pending
    // naming what the row names, never the class's refusal.
    expect(a).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: chain.sent.at(-1)!.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
    const landed = chain.sent.at(-1)!.hash;
    // A's bytes were B's: the same transaction, marked never named by A after B named and sent it.
    const state = await h.s.state();
    expect(state.some((e) => e.key === `unnamed:${landed.toLowerCase()}`)).toBe(true);
    // A repeat, past B's hold: the node's amounts still show the capture unexecuted. The transaction the row names is
    // judged on the finalized block's facts (its nonce passed, the escrow there shows the capture executed): nothing is
    // signed, at any nonce, so the capture executes once.
    vi.setSystemTime(Date.now() + 6_000);
    try {
      await h.s.settle(m.payload, m.requirements);
    } finally {
      vi.useRealTimers();
    }
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 40_000);

  it("sends the void of a capture that voids its remainder where a resend whose hold lapsed before it signed signs its capture after another resend's capture reached the node, and is refused its naming", async () => {
    const h = await held("capture");
    chain.nonces = true;
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; errorReason?: string; transaction: string }>;
    // The first send fails before it is signed: nothing is named, and the claim stays.
    sendFault = "unsigned";
    expect(await send()).toMatchObject({ success: false, transaction: "" });
    const m = h.settled.at(-1)!;
    // A takes the claim and waits before it signs; its hold lapses. B takes the claim and sends the capture. Once B's
    // capture reached the node, A goes on: it signs its own capture at the key's next nonce, which nothing ever takes,
    // and its naming is refused, so it sends nothing.
    // The order is held by the gate and the send's hook, not by time: A's hold lapses on the clock the record's hold
    // reads (`Date`), while A's own deadline, on the monotonic clock, still has its whole wait left when it names.
    let open!: () => void;
    gate = { at: "sign", open: new Promise<void>((r) => (open = r)) };
    const a = h.s.settle(m.payload, m.requirements);
    try {
      // A waits at its signing (it took the gate).
      await until(() => gate === undefined);
      vi.setSystemTime(Date.now() + 6_000);
      // The module's state once A has answered, before B's own answer (whose success deletes what was kept).
      let afterA: { key: string }[] = [];
      onSent = async () => {
        open();
        await a;
        afterA = await h.s.state();
      };
      const b = await h.s.settle(m.payload, m.requirements);
      // A signed its capture and its naming was refused by the fence: its bytes were kept, marked never named, and were
      // never given to the node.
      // Answered from the row read again: pending, naming what the settle that took the claim named.
      expect(await a).toMatchObject({ success: false, errorReason: "settlement_pending" });
      const marked = afterA.filter((e) => e.key.startsWith("unnamed:")).map((e) => e.key.slice("unnamed:".length));
      expect(marked).toHaveLength(1);
      expect(afterA.some((e) => e.key === `signed:${marked[0]}`)).toBe(true);
      expect(chain.sent.map((t) => t.hash.toLowerCase())).not.toContain(marked[0]);
      // B's own answer: the capture's, pending or success (where the void went at once), never a refusal.
      expect(b.success === true || b.errorReason === "settlement_pending").toBe(true);
      // The capture landed once; its void is due. Repeats send it, once.
      const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
      for (let i = 0; i < 3 && !calls().includes("void"); i++) await h.s.settle(m.payload, m.requirements);
      expect(calls()).toEqual([...h.before, "capture", "void"]);
      const again = await h.s.settle(m.payload, m.requirements);
      expect(again.success === true || again.errorReason === "invalid_transaction_state").toBe(true);
      expect(again.transaction).toBe(capture);
      expect(calls()).toEqual([...h.before, "capture", "void"]);
    } finally {
      vi.useRealTimers();
    }
  }, 40_000);

  it("sends the void of a capture that voids its remainder where the capture is sent again after a first send that never reached the node", async () => {
    const h = await held("capture");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; transaction: string }>;
    sendFault = "throws";
    expect(await send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(await send()).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends the void of a capture that voids its remainder where the capture landed and the answer to its send was lost", async () => {
    const h = await held("capture");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; transaction: string }>;
    sendFault = "lost";
    const first = await send();
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    // The capture's own answer, its amount the capture's, as the class answers it with no fault.
    expect(first).toMatchObject({ success: true, transaction: capture, amount: "400000" });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("keeps the row of a capture whose void the node holds unmined until the void is mined, and sends the void again where the node drops it", async () => {
    const h = await held("capture");
    chain.nonces = true;
    // The capture lands and is answered; the void after it reaches the node, which holds it unmined.
    onSent = async () => {
      onSent = async () => {
        chain.withhold = true;
        shown = chain.sent.length - 1;
        chain.unmined = 1;
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Record<string, unknown>;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    const dropped = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    // The node drops the void unmined: its nonce is the key's next again.
    chain.evicted = new Set([dropped]);
    chain.sent.splice(chain.sent.length - 1, 1);
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    // The repeat sends the void again, and the capture is answered success, its amount the capture's.
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture, amount: "400000" });
    // The void the node dropped was taken out of what it holds; it holds one again: the same bytes, sent again at its nonce.
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(chain.sent.at(-1)!.hash).toBe(dropped);
  }, 30_000);

  it("answers a capture that voids its remainder with no fault as the class does: success naming the capture, with the capture's amount", async () => {
    const h = await held("capture");
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Record<string, unknown>;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(first).toMatchObject({ success: true, transaction: capture, amount: "400000" });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("answers the repeat that sends the void of a capture whose answer was lost while the node held it with the capture's amount, not the void's", async () => {
    const h = await held("capture");
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Record<string, unknown>;
    const capture = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture, amount: "400000" });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends the void of a delegated receiver authorizer's capture that voids its remainder (`voidRemainder`, no signature) on the repeat, where the node held the capture unmined and the answer was lost", async () => {
    const h = await held("capture", "delegated");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; errorReason?: string; transaction: string }>;
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await send();
    const capture = chain.sent.at(-1)!.hash;
    const m = h.settled.at(-1)!;
    expect(m.payload.payload).toMatchObject({ voidRemainder: true });
    expect(m.payload.payload).not.toHaveProperty("voidAuthorizerSignature");
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("keeps a capture whose void signature is empty, as x402's class reads it, a capture alone: once landed, its repeat is its success", async () => {
    const h = await held("capture");
    await h.keeping.capture(h.hash, { amount: "400000" });
    const kept = h.settled.at(-1)!;
    const m = { payload: { ...kept.payload, payload: { ...(kept.payload.payload as object), voidAuthorizerSignature: "" } } as PaymentPayload, requirements: kept.requirements };
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.s.settle(m.payload, m.requirements);
    const capture = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 30_000);

  it("answers a capture that voids its remainder from the row of the same capture without it, once that one landed: never a second success", async () => {
    const h = await held("capture");
    // The capture with the void of its remainder, signed on the amounts the hold left, kept and not yet sent.
    await h.keeping.capture(h.hash, { amount: "400000", voidRemainder: true } as never);
    const a = h.settled.at(-1)!;
    // The same capture without it lands first.
    const b = await h.send();
    expect(b).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
    expect(await h.s.settle(a.payload, a.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: b.transaction });
    // A void lands on its own; the capture with the void is still never a success.
    expect(await h.manager.voidPayment(h.hash)).toMatchObject({ success: true });
    expect(await h.s.settle(a.payload, a.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: b.transaction });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends the void a capture's claim carries where the same capture without it is presented under its row after the first send's answer was lost", async () => {
    const h = await held("capture");
    // The same capture without the void, signed on the amounts the hold left, kept and not yet sent.
    await h.keeping.capture(h.hash, { amount: "400000" });
    const plain = h.settled.at(-1)!;
    // The capture with the void is sent; the node holds it unmined and the answer is lost.
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    const capture = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    const withVoid = h.settled.at(-1)!;
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    // The capture without the void comes next under the same row: the void its claim carries is sent, then success.
    expect(await h.s.settle(plain.payload, plain.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(await h.s.settle(withVoid.payload, withVoid.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends no void for a capture whose claim never carried one, whichever body of its row is presented", async () => {
    const h = await held("capture");
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    const capture = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture"]);
    expect((await h.s.state()).filter((r) => r.key.startsWith("void-for:"))).toEqual([]);
  }, 30_000);

  it("sends no second void where the node cannot say whether it holds the void the class sent after a capture it answered success", async () => {
    const h = await held("capture");
    // The capture lands and is answered. The void after it reaches the node, which holds it unmined, and every lookup of
    // the void by its hash fails while the settle runs.
    let failing = false;
    let failed = 0;
    onSent = async () => {
      onSent = async () => {
        const sentVoid = chain.sent.at(-1)!.hash;
        chain.withhold = true;
        shown = chain.sent.length - 1;
        chain.unmined = 1;
        failing = true;
        chain.hook = async (method, params) => {
          if (failing && method === "eth_getTransactionByHash" && params[0] === sentVoid) {
            failed++;
            throw new Error("the node did not answer");
          }
        };
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    failing = false;
    chain.hook = undefined;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(failed).toBeGreaterThan(0);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    // The node mines the void: the repeat completes the capture, and sends nothing more.
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("refuses a capture that voids its remainder whose expected amounts another capture consumed, naming that capture from the escrow's events: nothing is sent", async () => {
    const h = await held("capture");
    // The capture with the void, signed on the amounts the hold left, kept; another capture of another amount lands.
    await h.keeping.capture(h.hash, { amount: "400000", voidRemainder: true } as never);
    const late = h.settled.at(-1)!;
    const other = await h.manager.capture(h.hash, { amount: "300000" });
    expect(other).toMatchObject({ success: true });
    const before = calls();
    // The class refuses it (its expected amounts no longer stand); the events read from the hold option's position show
    // the other capture consumed them.
    expect(await h.s.settle(late.payload, late.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: other.transaction });
    expect(calls()).toEqual(before);
  }, 30_000);

  it("sends the void of a capture that voids its remainder again where the class answered the capture success and the void's send never reached the node", async () => {
    const h = await held("capture");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; errorReason?: string; transaction: string }>;
    // The capture's send lands and is answered; the void's send after it never reaches the node.
    onSent = async () => {
      sendFault = "throws";
    };
    const first = await send();
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(first).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("answers a capture that voids its remainder success, and sends its void no more, where the escrow reverted the void sent after the capture's lost answer", async () => {
    const h = await held("capture");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; transaction: string }>;
    sendFault = "lost";
    revertNext = "void";
    const first = await send();
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(first).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends the void of a capture that voids its remainder on the repeat, where the node held the capture unmined and the answer to its send was lost", async () => {
    const h = await held("capture");
    const send = () => h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never) as Promise<{ success: boolean; errorReason?: string; transaction: string }>;
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await send();
    const capture = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture"]);
    // Mined: the escrow took the capture, and the remainder is still capturable.
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("answers a refund that another refund on the same expected amounts consumed final, naming that refund, from the escrow's events", async () => {
    const h = await held("refund");
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const m = h.settled.at(-1)!;
    // Another refund, signed on the same amounts the first expects, lands first.
    const other = await h.manager.refund(h.hash, { amount: "100000" });
    expect(other).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
    for (let i = 0; i < 2; i++) {
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: other.transaction });
    }
    expect(calls()).toEqual([...h.before, "refund"]);
  });

  it("sends the capture nothing more while the node holds its first send unmined, its answer lost", async () => {
    const h = await held("capture");
    // The node takes the send, holds it in its pool, and the answer naming it is lost.
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    // The settler named the capture before it sent it, and the node holds it: pending, naming it, never a refusal.
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: chain.sent.at(-1)!.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
    const m = h.settled.at(-1)!;
    // The escrow still shows the amounts the capture expects; only the gas key's unmined send says it may land.
    for (let i = 0; i < 2; i++) {
      const again = await h.s.settle(m.payload, m.requirements);
      expect(again.success).toBe(false);
      expect(calls()).toEqual([...h.before, "capture"]);
    }
  });

  it("sends one capture, answered pending and then success, where an earlier settle's named send reaches the node unmined between a resend's read of it and the resend's own send", async () => {
    const h = await held("capture");
    chain.nonces = true;
    // The first send fails before it is signed: the row names nothing, and the claim stays.
    sendFault = "unsigned";
    expect(await h.send()).toMatchObject({ success: false, transaction: "" });
    const m = h.settled.at(-1)!;
    // A takes the claim, signs and names its capture, and its send is held back past its hold.
    let open!: () => void;
    gate = { at: "send", open: new Promise<void>((r) => (open = r)) };
    const a = h.s.settle(m.payload, m.requirements);
    await new Promise((r) => setTimeout(r, 6_000));
    // B takes the claim. Its lookup finds A's capture nowhere, and the finalized block does not show its nonce passed,
    // so B would send A's same signed bytes. As B reads the key's pending count for that, A's capture reaches the node,
    // which holds it unmined: B sends nothing.
    let reached!: () => void;
    const aReached = new Promise<void>((r) => (reached = r));
    let fired = false;
    chain.hook = async (method, params) => {
      if (fired) return;
      if (method !== "eth_getTransactionCount" || params[1] !== "pending") return;
      fired = true;
      chain.withhold = true;
      shown = chain.sent.length;
      chain.unmined = 1;
      onSent = async () => reached();
      open();
      await aReached;
    };
    const b = await h.s.settle(m.payload, m.requirements);
    await a;
    chain.hook = undefined;
    expect(fired).toBe(true);
    // One capture reached the node: B's, signed at the nonce of A's, cannot land beside it.
    expect(calls()).toEqual([...h.before, "capture"]);
    const landed = chain.sent.at(-1)!.hash;
    // A capture the node holds unmined may land: B's answer is pending, never a refusal.
    expect(b).toMatchObject({ success: false, errorReason: "settlement_pending" });
    // Once it is mined, the repeat is success, naming it, and nothing more is sent.
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 30_000);

  it("never signs a capture at a new nonce where the capture landed and the endpoint's lookup by hash finds nothing, while its latest reads are behind and the key's count has passed the nonce", async () => {
    const h = await held("capture");
    // The node takes the capture and mines it; the answer naming it is lost, and the endpoint's lookups by hash and its
    // state at `latest` come from a node behind the capture, while the key's mined count has passed the capture's nonce.
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
    const m = h.settled.at(-1)!;
    const again = await h.s.settle(m.payload, m.requirements);
    // The finalized block, named by its hash, shows the capture's expected amounts gone: nothing is signed.
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(again).toMatchObject({ success: false });
    chain.unfound = undefined;
    shown = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("answers a capture whose answer was lost pending, never success, where the escrow's logs come from a node on another fork and name a transaction the finalized chain does not hold", async () => {
    const h = await held("capture");
    sendFault = "lost";
    // The capture lands; the answer naming it is lost and the endpoint's lookups by hash do not find it, so the read
    // replays the escrow's logs. Those come from a node on another fork, where another transaction emitted the event.
    const other = keccak256(toHex("a transaction on another fork"));
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      chain.forkLogs = new Map([[chain.sent.at(-1)!.hash, other]]);
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed });
    const m = h.settled.at(-1)!;
    for (let i = 0; i < 2; i++) {
      const again = await h.s.settle(m.payload, m.requirements);
      expect(again).toMatchObject({ success: false, errorReason: "settlement_pending" });
    }
    expect(calls()).toEqual([...h.before, "capture"]);
    // The chain's own node answers the logs and the lookups: the capture, by the transaction that landed.
    chain.forkLogs = undefined;
    chain.unfound = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("answers a refund another refund consumed pending, never final, where the escrow's logs come from a node on another fork and name a transaction the finalized chain does not hold", async () => {
    const h = await held("refund");
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const m = h.settled.at(-1)!;
    const taker = await h.manager.refund(h.hash, { amount: "100000" });
    expect(taker).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
    const other = keccak256(toHex("a transaction on another fork"));
    chain.forkLogs = new Map([[taker.transaction.toLowerCase(), other]]);
    for (let i = 0; i < 2; i++) {
      const again = await h.s.settle(m.payload, m.requirements);
      expect(again).toMatchObject({ success: false, errorReason: "settlement_pending" });
    }
    chain.forkLogs = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: taker.transaction });
    expect(calls()).toEqual([...h.before, "refund"]);
  });

  it("signs a capture at a new nonce only once the finalized block shows its first transaction's nonce taken and the capture unexecuted", async () => {
    const h = await held("capture");
    const own = gasKey(node!.url, GAS_KEY);
    // The capture is signed and named; its send never reaches the node.
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
    // Another transaction of the gas key takes its nonce, mined above the finalized block.
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    chain.finalized = 1000n + BigInt(chain.sent.length - 1);
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
    // Finalized: the count there has passed the nonce, and the escrow's amounts there still stand.
    chain.finalized = undefined;
    const paid = await h.s.settle(m.payload, m.requirements);
    expect(paid).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: paid.transaction });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("sends nothing for a capture whose transaction the node shows mined by its hash, where the read reached a node that showed neither it nor its effect", async () => {
    const h = await held("capture");
    // The node mines the capture and the answer to its send is lost; the endpoint answers from a node that shows
    // neither the transaction nor its effect on the escrow's state.
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const pooled = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: pooled.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
    const m = h.settled.at(-1)!;
    // An endpoint over several nodes: the repeat's first two lookups by its hash (the replacement's look, and the
    // read's) reach a node that does not hold it, so the read finds the capture still to land; the key's own look
    // reaches one that holds it.
    chain.unfound = new Set([pooled.hash]);
    let lookups = 0;
    chain.hook = async (method) => {
      if (method === "eth_getTransactionByHash" && ++lookups === 3) chain.unfound = undefined;
    };
    // The repeat gives the capture to the class again; the key judges the transaction it signed before by the node's
    // answer for its hash, mined, and sends nothing.
    const again = await h.s.settle(m.payload, m.requirements);
    // Its key's look reached the node that holds it, and the read after the class's failure answers the capture
    // that landed: one capture, never a second at another nonce.
    expect(lookups).toBe(3);
    expect(again).toMatchObject({ success: true, transaction: pooled.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("sends nothing where two captures signed at different nonces may both still land, as a finalized block that trails the one that showed the first unable to", async () => {
    const h = await held("capture");
    const own = gasKey(node!.url, GAS_KEY);
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false });
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    const m = h.settled.at(-1)!;
    // Finalized: the first capture's nonce is taken and the capture unexecuted, so a second is signed at a new nonce;
    // its send never reaches the node either.
    sendFault = "throws";
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
    // A node whose finalized block trails the other transaction: neither capture's nonce is shown taken there, so
    // either may land, and nothing is sent.
    chain.finalized = 1000n + BigInt(chain.sent.length - 1);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
  });

  it("answers a capture pending, never refused, and sends it nothing more, where the node took its send unmined and the answer was lost, while its lookup by hash does not find it", async () => {
    const h = await held("capture");
    // The endpoint took the send and holds it unmined; the answer naming it is lost; its lookup by hash is answered by a
    // node that does not hold it yet, while the key's pending count includes it.
    chain.withhold = true;
    chain.unindexed = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    const sent = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    expect(calls()).toEqual([...h.before, "capture"]);
    const m = h.settled.at(-1)!;
    for (let i = 0; i < 2; i++) {
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
      expect(calls()).toEqual([...h.before, "capture"]);
    }
    // Once it is mined, the repeat is success, naming it.
    chain.withhold = false;
    chain.unindexed = undefined;
    shown = undefined;
    chain.unmined = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: sent });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("sends the capture again, and it lands once, where the node evicted the first send unmined after the class's wait for it ended", async () => {
    const h = await held("capture");
    chain.nonces = true;
    // The node takes the capture and holds it unmined; the class's wait for its receipt ends.
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    const first = await h.send();
    const evicted = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: evicted });
    expect(calls()).toEqual([...h.before, "capture"]);
    // The node evicts it: it holds it no longer, and its nonce is the key's next again.
    chain.evicted = new Set([evicted]);
    chain.sent.splice(chain.sent.length - 1, 1);
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    // The escrow still shows the amounts the capture expects, and nothing of the key is unmined: the repeat sends it,
    // signed at the evicted one's nonce, and it lands.
    const again = await h.s.settle(m.payload, m.requirements);
    expect(again).toMatchObject({ success: true, transaction: chain.sent.at(-1)!.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: again.transaction });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("sends no replacement of a held capture on a repeat once the network's fee budget is spent, and answers pending naming the capture", async () => {
    // The authorization's fee (its receipt's gas used at its price, 65,000 at 1.5 gwei) and 1 wei more: the capture's
    // fee, counted at its bound while it is held, spends it.
    budgetNext = 65_000n * 1_500_000_000n + 1n;
    const h = await held("capture");
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // Spent, as /verify of another message of the payment (its void, kept and not sent) shows.
    await h.keeping.voidPayment(h.hash);
    const other = h.settled.at(-1)!;
    await vi.waitFor(async () => expect(await h.s.verify(other.payload, other.requirements)).toMatchObject({ isValid: false, invalidReason: "fee_budget_spent" }), { timeout: 5_000 });
    // Held below the base fee: a replacement is due, and the budget is spent.
    chain.baseFee = 100_000_000_000n;
    for (let i = 0; i < 2; i++) {
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    }
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("replaces a capture the node holds unmined for fees below those it asks at the same nonce, with both fees raised, and sends nothing else", async () => {
    const h = await held("capture");
    // Signed for a priority fee of 1 wei and a fee cap of 1 wei, below the node's base fee (1 gwei) and the priority
    // fee it asks (0.5 gwei): the node holds it unmined.
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // The repeat: one transaction more, at the same nonce, its fees raised to at least the node's ask, named in the
    // row: the node mines it, and it is the success.
    const again = await h.s.settle(m.payload, m.requirements);
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.hash).not.toBe(low.hash);
    expect(high.nonce).toBe(low.nonce);
    expect(high.input).toBe(low.input);
    expect(high.maxPriorityFeePerGas).toBeGreaterThanOrEqual(500_000_000n);
    expect(high.maxFeePerGas).toBeGreaterThanOrEqual(2n * 1_000_000_000n + high.maxPriorityFeePerGas!);
    expect(again).toMatchObject({ success: true, transaction: high.hash });
    // Final: nothing more is sent.
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
  });

  /** Waits, in real time, until `done` holds, at most five seconds. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(done()).toBe(true);
  }

  for (const step of ["capture", "refund"] as const) {
    it(`never answers the manager's ${step} success naming a transaction a repeat replaced at its nonce while the first settle still waited for its receipt: pending, then success naming the replacement that executed it`, async () => {
      // The receipt wait outlasts the hold, as x402's 180 s wait outlasts the settler's 30 s hold.
      outlasting = { receiptMs: 8_000, holdMs: 1_000 };
      const h = await held(step);
      const before = chain.sent.length;
      // Signed below the node's base fee: the node holds it unmined, and the escrow's state does not show it.
      feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
      onSent = async () => {
        chain.pooled = new Set([chain.sent.at(-1)!.hash]);
        shown = chain.sent.length - 1;
      };
      const looked = () => chain.methods.filter((m) => m === "eth_getTransactionByHash").length;
      const lookups = looked();
      const first = h.send();
      // The first settle waits for its receipt, and its wait has seen the transaction in the pool.
      await until(() => chain.sent.length === before + 1 && looked() > lookups);
      const low = chain.sent.at(-1)!;
      // The finalized block trails what is sent next, so the repeat's read is not final.
      chain.finalized = BigInt(1000 + chain.sent.length);
      await new Promise((r) => setTimeout(r, 1_100));
      const m = h.settled.at(-1)!;
      // The repeat past the hold replaces it at the same nonce (rule 2); the node mines the replacement.
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
      expect(chain.sent).toHaveLength(before + 2);
      const high = chain.sent.at(-1)!;
      expect(high.nonce).toBe(low.nonce);
      shown = undefined;
      const answered = await first;
      // Never success naming the transaction that did not execute.
      expect(answered).not.toMatchObject({ success: true, transaction: low.hash });
      expect((await h.s.rows()).filter((r) => r.final && r.transaction === low.hash)).toEqual([]);
      // Once the replacement's block is finalized, a repeat answers success naming the replacement, sending nothing.
      chain.finalized = undefined;
      await new Promise((r) => setTimeout(r, 1_100));
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: high.hash });
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: high.hash });
      expect(chain.sent).toHaveLength(before + 2);
    });
  }

  it("never answers a capture success where another of the gas key's transactions took its nonce while its first settle still waited for its receipt, and keeps what it signed", async () => {
    outlasting = { receiptMs: 8_000, holdMs: 1_000 };
    const h = await held("capture");
    const before = chain.sent.length;
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const looked = () => chain.methods.filter((m) => m === "eth_getTransactionByHash").length;
    const lookups = looked();
    const first = h.send();
    await until(() => chain.sent.length === before + 1 && looked() > lookups);
    const dropped = chain.sent.at(-1)!;
    // The node drops the capture from its pool: its nonce is the key's next again, and the head does not go back.
    chain.evicted = new Set([dropped.hash]);
    chain.sent.splice(chain.sent.indexOf(dropped), 1);
    chain.deeper = 1n;
    shown = undefined;
    chain.finalized = BigInt(1000 + chain.sent.length);
    // Another payment's hold, from the same gas key, is signed at that nonce and mined.
    const other = await route(h.s, { captureMode: "deferred" }, []);
    expect(await other.settle("before-handler")).toMatchObject({ success: true });
    const took = chain.sent.at(-1)!;
    expect(took.nonce).toBe(dropped.nonce);
    const answered = await first;
    expect(answered).not.toMatchObject({ success: true });
    const row = (await h.s.rows()).find((r) => r.transaction === dropped.hash);
    expect(row?.final).toBe(false);
    expect(calls().filter((c) => c === "capture")).toEqual([]);
    expect((await h.s.state()).some((e) => e.key === `signed:${dropped.hash}`)).toBe(true);
  });

  for (const [failure, fail] of [
    ["the send fails before it reaches the node", () => (sendFault = "throws")],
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
    it(`replaces a held capture again on a later repeat where its replacement was never held (${failure}), and it lands once`, async () => {
      const h = await held("capture");
      feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
      onSent = async () => {
        chain.pooled = new Set([chain.sent.at(-1)!.hash]);
        chain.unmined = 1;
        shown = chain.sent.length - 1;
      };
      const first = await h.send();
      const low = chain.sent.at(-1)!;
      expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
      const m = h.settled.at(-1)!;
      // The base fee stays above the held cap; the replacement's send fails.
      fail();
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
      expect(calls()).toEqual([...h.before, "capture"]);
      chain.hook = undefined;
      // A later repeat replaces the held capture again: the node mines the replacement, and it is the success.
      const again = await h.s.settle(m.payload, m.requirements);
      expect(calls()).toEqual([...h.before, "capture", "capture"]);
      const high = chain.sent.at(-1)!;
      expect(high.nonce).toBe(low.nonce);
      expect(high.input).toBe(low.input);
      expect(high.maxFeePerGas).toBeGreaterThanOrEqual(2n * 1_000_000_000n + high.maxPriorityFeePerGas!);
      expect(again).toMatchObject({ success: true, transaction: high.hash });
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
      expect(calls()).toEqual([...h.before, "capture", "capture"]);
    });
  }

  it("where the node refuses every replacement of a held capture, answers each repeat after the first naming the capture it holds, tries the same replacement at its nonce, and sends nothing else", async () => {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    const tried: Hex[] = [];
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") {
        tried.push(params[0] as Hex);
        throw new Error("replacement transaction underpriced");
      }
    };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    for (let i = 0; i < 3; i++) {
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    }
    chain.hook = undefined;
    expect(tried).toHaveLength(4);
    expect(new Set(tried.map((t) => keccak256(t))).size).toBe(1);
    expect(parseTransaction(tried[0]!).nonce).toBe(Number(low.nonce));
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  // A pending answer names what the row names when it is given, and the read of that settle is of that transaction.
  async function heldLow() {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    return { h, low, m: h.settled.at(-1)! };
  }

  it("answers the repeat whose replacement's send failed naming the capture the node holds, which the row names again", async () => {
    const { h, low, m } = await heldLow();
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction") throw new Error("replacement transaction underpriced");
    };
    const answer = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    expect((await h.s.rows()).filter((r) => !r.final).map((r) => r.transaction)).toEqual([low.hash]);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
  });

  it("answers the repeat that finds a capture's replacement whose send failed held by the node naming what the row names", async () => {
    const { h, low, m } = await heldLow();
    let late: Hex | undefined;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction" && late === undefined) {
        late = params[0] as Hex;
        throw new Error("the gateway failed");
      }
    };
    await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    chain.pooled = new Set([keccak256(late!)]);
    chain.evicted = new Set([low.hash]);
    await gasKey(node!.url, GAS_KEY).sendRawTransaction({ serializedTransaction: late! });
    const answer = await h.s.settle(m.payload, m.requirements);
    const named = (await h.s.rows()).filter((r) => !r.final).map((r) => r.transaction);
    expect(named).toHaveLength(1);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: named[0] });
  });

  it("answers the repeat whose capture replacement the node takes, after an earlier send of it failed, naming that replacement, which the row names", async () => {
    const { h, low, m } = await heldLow();
    const hold = chain.pooled!;
    let refused = false;
    chain.hook = async (method, params) => {
      if (method !== "eth_sendRawTransaction") return;
      if (!refused) {
        refused = true;
        throw new Error("insufficient funds for gas * price + value");
      }
      hold.add(keccak256(params[0] as Hex));
    };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const answer = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    const replacement = chain.sent.at(-1)!.hash;
    expect(replacement).not.toBe(low.hash);
    expect((await h.s.rows()).filter((r) => !r.final).map((r) => r.transaction)).toEqual([replacement]);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: replacement });
  });

  it("reads a held legacy capture's tip as its gas price above the base fee: not replaced while that meets the node's suggestion, and replaced once the suggestion passes it, with a tip above its gas price", async () => {
    const h = await held("capture");
    const GAS_PRICE = 3_000_000_000n;
    legacyNext = GAS_PRICE;
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(parseTransaction(low.raw).type).toBe("legacy");
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    const hold = chain.pooled!;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") hold.add(keccak256(params[0] as Hex));
    };
    // Base fee 1 gwei: its tip is 2 gwei, above the 1 gwei the node suggests. A whole settle wait later: nothing.
    chain.tip = 1_000_000_000n;
    await new Promise((r) => setTimeout(r, 5_500));
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
    // The node suggests 2.5 gwei, above its 2 gwei tip and below its 3 gwei price: replaced, its tip above the gas
    // price, so that it pays more per gas at any base fee.
    chain.tip = 2_500_000_000n;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.hook = undefined;
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(parseTransaction(high.raw).maxPriorityFeePerGas! > GAS_PRICE).toBe(true);
    expect(high.maxFeePerGas).toBeGreaterThanOrEqual(2n * 1_000_000_000n + high.maxPriorityFeePerGas!);
  }, 30_000);

  it("names a capture's replacement in the row before it reaches the node, and sends none where that naming fails", async () => {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // The node mines nothing more while it holds the capture: the replacement, once sent, is held too.
    const hold = chain.pooled!;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") hold.add(keccak256(params[0] as Hex));
    };
    // The replacement's naming write fails: nothing is sent.
    naming.before = async () => {
      naming.before = undefined;
      throw new Error("the store call failed");
    };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(calls()).toEqual([...h.before, "capture"]);
    // Named, then sent: when its send reaches the node, the row names it.
    let atSend: string[] | undefined;
    chain.hook = async (method, params) => {
      if (method !== "eth_sendRawTransaction") return;
      hold.add(keccak256(params[0] as Hex));
      if (atSend === undefined) atSend = (await h.s.rows()).map((r) => String(r.transaction));
    };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.hook = undefined;
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(atSend).toContain(high.hash);
  });

  it("answers a capture whose answer was lost success once its block, 3,000 below the finalized one on a node without EIP-2935, is shown on the finalized chain, walking on from where each repeat stopped; a fork block that deep never", async () => {
    const h = await held("capture");
    sendFault = "lost";
    // The node behind the capture while the answer is lost: no receipt, no logs, the escrow's amounts as before it.
    onSent = async () => {
      chain.unindexed = true;
      chain.withhold = true;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed });
    chain.unindexed = undefined;
    chain.withhold = false;
    shown = undefined;
    chain.deeper = 3_000n;
    const m = h.settled.at(-1)!;
    // Its receipt answered from a node on another fork: never final, however many repeats walk.
    chain.forked = new Set([landed]);
    for (let i = 0; i < 4; i++) expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.forked = undefined;
    // Each repeat walks at most ANCESTRY_WALK (1,024) headers on from the lowest block shown before: final within a few.
    const answers: { success: boolean }[] = [];
    for (let i = 0; i < 4 && answers.at(-1)?.success !== true; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    expect(answers.at(-1)).toMatchObject({ success: true, transaction: landed });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("answers a capture final, naming it, where the node mined and the escrow reverted the transaction a named replacement replaced, and dropped the replacement", async () => {
    const h = await held("capture");
    const own = gasKey(node!.url, GAS_KEY);
    // Signed below the base fee, held; the escrow will revert it when it is mined.
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    revertNext = "capture";
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // The repeat names and sends the replacement, which the node holds too.
    const hold = chain.pooled!;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") hold.add(keccak256(params[0] as Hex));
    };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.hook = undefined;
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect((await h.s.rows()).map((r) => r.transaction)).toContain(high.hash);
    // The node mines the original, which the escrow reverts, and drops the replacement.
    chain.sent.splice(chain.sent.indexOf(high), 1);
    chain.evicted = new Set([high.hash]);
    chain.pooled = undefined;
    chain.unmined = undefined;
    shown = undefined;
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    // The receipt answered from a node on another fork, its block not the finalized chain's at that number: not final.
    chain.forked = new Set([low.hash]);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.forked = undefined;
    const final = await h.s.settle(m.payload, m.requirements);
    expect(final).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: low.hash });
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: low.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("replaces a capture held with a tip below the node's suggestion and its fee cap above the base fee only a whole settle wait after it was signed", async () => {
    const h = await held("capture");
    // A fee cap of 10 gwei, above the base fee (1 gwei); a tip of 1 wei, below the node's suggestion (0.5 gwei).
    feesNext = { maxFeePerGas: 10_000_000_000n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    const hold = chain.pooled!;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") hold.add(keccak256(params[0] as Hex));
    };
    // Before a whole settle wait: nothing.
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(calls()).toEqual([...h.before, "capture"]);
    // A whole settle wait after it was signed: replaced at the same nonce, at the node's suggested tip.
    await new Promise((r) => setTimeout(r, 5_500));
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(high.maxPriorityFeePerGas).toBe(500_000_000n);
    // Held at the node's suggestion: repeats alone never raise it again.
    await new Promise((r) => setTimeout(r, 5_500));
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    chain.hook = undefined;
  }, 30_000);

  it("replaces the void of a capture's remainder the node holds below the base fee at its nonce, and where the node mines the original, which the escrow reverts, and drops the replacement, answers the capture as landed", async () => {
    const h = await held("capture");
    onSent = async () => {
      feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
      revertNext = "void";
      onSent = async () => {
        chain.pooled = new Set([chain.sent.at(-1)!.hash]);
        chain.unmined = 1;
        shown = chain.sent.length - 1;
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Record<string, unknown>;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    const low = chain.sent.at(-1)!;
    const m = h.settled.at(-1)!;
    const hold = chain.pooled!;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") hold.add(keccak256(params[0] as Hex));
    };
    const second = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(high.hash).not.toBe(low.hash);
    expect(calls()).toEqual([...h.before, "capture", "void", "void"]);
    chain.pooled = undefined;
    chain.evicted = new Set([high.hash]);
    chain.sent.splice(chain.sent.indexOf(high), 1);
    chain.unmined = undefined;
    shown = undefined;
    const own = gasKey(node!.url, GAS_KEY);
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    // The void the escrow reverted is not sent again, and the capture is answered as landed.
    const answers: unknown[] = [];
    for (let i = 0; i < 3; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(answers[0]).toMatchObject({ success: true, transaction: capture });
    expect(answers.at(-1)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: capture });
  }, 30_000);

  it("sends the void of a capture's remainder at a new nonce where its first send never reached the node, another transaction took its nonce, and the escrow's capturable amount at the finalized block shows it unexecuted", async () => {
    const h = await held("capture");
    const own = gasKey(node!.url, GAS_KEY);
    // The capture lands; every send of the void the class sends after it is refused before it reaches the node.
    onSent = async () => {
      chain.refuse = 10;
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Record<string, unknown>;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(first).toMatchObject({ success: false, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture"]);
    chain.refuse = undefined;
    // Another transaction of the gas key takes the void's nonce, at or below the finalized block (the head).
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    const m = h.settled.at(-1)!;
    // The void's first transaction can never execute and the remainder is still capturable: a void at a new nonce.
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  });

  it("keeps the signed bytes of an escrow message's calls while it may be sent again, and deletes them once it is final", async () => {
    const signed = async () => (await h.s.state()).filter((r) => r.key.startsWith("signed")).map((r) => r.key);
    const h = await held("capture");
    // The node takes the capture and holds it unmined; the answer naming it is lost: it may still be sent again.
    chain.withhold = true;
    shown = chain.sent.length;
    chain.unmined = 1;
    sendFault = "lost";
    const first = await h.send();
    const sent = chain.sent.at(-1)!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    expect(await signed()).toEqual(expect.arrayContaining([`signed:${sent}`]));
    // Mined: the repeat reads it settled, final, and the bytes go.
    chain.withhold = false;
    shown = undefined;
    chain.unmined = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: sent });
    expect(await signed()).toEqual([]);
    // A void whose first send never reached the node, sent again: the class's success makes the row final.
    sendFault = "throws";
    expect(await h.manager.voidPayment(h.hash)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(await signed()).not.toEqual([]);
    expect(await h.manager.voidPayment(h.hash)).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(await signed()).toEqual([]);
  });

  it("does not start where auth-capture is registered with a gas key that cannot sign without sending, and starts with one that can", async () => {
    node = await evmNode(chainOf(Math.floor(Date.now() / 1000), [USDC]));
    const { signTransaction: _sign, sendRawTransaction: _send, ...bare } = gasKey(node.url, GAS_KEY);
    await expect(settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: bare, schemes: ["auth-capture"] }] })).rejects.toThrow(
      `evm on ${NETWORK}: auth-capture needs a signer that gives signTransaction and sendRawTransaction`,
    );
    await expect(settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: bare }] })).rejects.toThrow("auth-capture needs a signer");
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: bare, schemes: ["exact"] }] });
    await settler.close();
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: gasKey(node.url, GAS_KEY), schemes: ["auth-capture"] }] });
  });

  it("never sends a capture its receiver authorizer did not sign under the row of one whose first send failed", async () => {
    const h = await held("capture");
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const m = h.settled.at(-1)!;
    // The same message, so the same row and the same body: signed by another key.
    const stranger = privateKeyToAccount(key("not-the-receiver-authorizer"));
    const unsigned = { ...m.payload, payload: { ...(m.payload.payload as object), authorizerSignature: await stranger.signMessage({ message: "capture" }) } } as PaymentPayload;
    // The class's check of the receiver authorizer's signature refuses it, and nothing is sent. The row names the
    // transaction signed for the message, which may still land: the answer is pending naming it, never a refusal.
    const twin = await h.s.settle(unsigned, m.requirements);
    expect(twin).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: (await h.s.claims()).find((c) => !c.final)!.sent.at(-1) });
    expect(calls()).toEqual(h.before);
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture"]);
  });

  it("sends nothing for the void of a capture's remainder while the capture, mined and then gone from the node at its nonce, may still land", async () => {
    const h = await held("capture");
    type Answer = { success: boolean; errorReason?: string; transaction: string };
    let capture: string | undefined;
    let receipted = false;
    let gone = false;
    let sentAfter = 0;
    onSent = async () => {
      capture = chain.sent.at(-1)!.hash.toLowerCase();
    };
    // The capture is mined and the class's wait has its receipt. At the next lookup of it by its hash, the block that held
    // it has been reorganised away and the node dropped it: it shows it no longer, and its nonce is the key's next again.
    chain.hook = async (method, params) => {
      if (gone) {
        if (method === "eth_sendRawTransaction") sentAfter++;
        return;
      }
      if (capture === undefined || String(params[0]).toLowerCase() !== capture) return;
      if (method === "eth_getTransactionReceipt") receipted = true;
      else if (method === "eth_getTransactionByHash" && receipted) {
        chain.evicted = new Set([capture]);
        chain.sent.splice(
          chain.sent.findIndex((t) => t.hash.toLowerCase() === capture),
          1,
        );
        gone = true;
      }
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as Answer;
    chain.hook = undefined;
    expect(gone).toBe(true);
    // The capture may still land at its nonce, and a void sent now could land first: neither its void nor anything else is
    // sent, and the capture is pending, never a success.
    expect(sentAfter).toBe(0);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual(h.before);
  }, 30_000);

  it("sends no second void of a capture's remainder where the void the class sent in the same settle is mined and the endpoint's lookups by hash do not find it", async () => {
    const h = await held("capture");
    // The capture lands. The void after it reaches the node and is mined, while the endpoint's lookups by hash, and its
    // state at `latest`, come from a node behind it.
    onSent = async () => {
      onSent = async () => {
        chain.unfound = new Set([chain.sent.at(-1)!.hash]);
        shown = chain.sent.length - 1;
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    // The void it sent is judged by the finalized block, which shows it executed: no second void, and the capture pending.
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    // The endpoint catches up: the repeat answers the capture success, and sends nothing.
    chain.unfound = undefined;
    shown = undefined;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);

  it("sends no replacement of a held capture that the gas key signs at fees other than those asked, and replaces it once the key signs the fees asked", async () => {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // The key fills the replacement's fees itself, 2 wei each, not the raised fees it is asked for: nothing is sent.
    feesNext = { maxFeePerGas: 2n, maxPriorityFeePerGas: 2n };
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    expect(feesNext).toBeUndefined();
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(chain.sent.filter((t) => t.maxFeePerGas === 2n)).toEqual([]);
    // Signed with the fees asked: replaced at its nonce, and the replacement lands.
    const again = await h.s.settle(m.payload, m.requirements);
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(high.maxFeePerGas).toBeGreaterThanOrEqual(2n * 1_000_000_000n + high.maxPriorityFeePerGas!);
    expect(again).toMatchObject({ success: true, transaction: high.hash });
  });

  it("sends no replacement of a held capture for a copy of its message its receiver authorizer did not sign, and replaces it for the message itself", async () => {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    onSent = async () => {
      chain.pooled = new Set([chain.sent.at(-1)!.hash]);
      chain.unmined = 1;
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    // The same message under the same row, its receiver authorizer's signature another key's: the class refuses it, and
    // nothing is sent for it, not even a replacement of the capture the node holds below its base fee.
    const stranger = privateKeyToAccount(key("not-the-receiver-authorizer"));
    const unsigned = { ...m.payload, payload: { ...(m.payload.payload as object), authorizerSignature: await stranger.signMessage({ message: "capture" }) } } as PaymentPayload;
    expect(await h.s.verify(unsigned, m.requirements)).toMatchObject({ isValid: false });
    expect(await h.s.settle(unsigned, m.requirements)).toMatchObject({ success: false });
    expect(calls()).toEqual([...h.before, "capture"]);
    // The message itself: replaced at its nonce, and the replacement lands.
    const again = await h.s.settle(m.payload, m.requirements);
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
    const high = chain.sent.at(-1)!;
    expect(high.nonce).toBe(low.nonce);
    expect(again).toMatchObject({ success: true, transaction: high.hash });
  });

  it("answers a capture that voids its remainder success naming the capture, never the void, where the node mined the replacement of the void it held below the base fee", async () => {
    const h = await held("capture");
    // The capture lands; the void after it is signed below the base fee, and the node holds it unmined.
    onSent = async () => {
      feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
      onSent = async () => {
        chain.pooled = new Set([chain.sent.at(-1)!.hash]);
        shown = chain.sent.length - 1;
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    const low = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    const m = h.settled.at(-1)!;
    // The repeat replaces the void at its nonce, naming the replacement; the node mines the replacement, which executes,
    // and drops the void it replaced.
    chain.hook = async (method) => {
      if (method !== "eth_sendRawTransaction") return;
      chain.hook = undefined;
      chain.sent.splice(chain.sent.indexOf(low), 1);
      chain.evicted = new Set([low.hash]);
      chain.pooled = undefined;
      shown = undefined;
    };
    const again = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    const high = chain.sent.at(-1)!;
    expect(high.hash).not.toBe(low.hash);
    expect(high.nonce).toBe(low.nonce);
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    // The row names the void's replacement last, whose receipt holds the escrow's void, not this capture: the answer
    // names the capture, read from the escrow's events.
    expect(again).toMatchObject({ success: true, transaction: capture });
  }, 30_000);

  it("answers the repeat of a capture that voids its remainder pending naming the capture, never its void, where both are mined and the endpoint's state lags both", async () => {
    const h = await held("capture");
    const atHold = chain.sent.length;
    // The capture lands and is answered. The void after it reaches the node, which holds it unmined, and every lookup of
    // the void by its hash fails while the settle runs.
    let failing = false;
    onSent = async () => {
      onSent = async () => {
        const sentVoid = chain.sent.at(-1)!.hash;
        chain.withhold = true;
        shown = chain.sent.length - 1;
        chain.unmined = 1;
        failing = true;
        chain.hook = async (method, params) => {
          if (failing && method === "eth_getTransactionByHash" && params[0] === sentVoid) throw new Error("the node did not answer");
        };
      };
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    failing = false;
    chain.hook = undefined;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    // The node mines the void. Its receipts show the capture and the void, while the endpoint's state at `latest` comes
    // from a node behind both, so the read gives the capture to the class again. The capture is the transaction that
    // holds the capture's event; the void, executed, is not it.
    chain.withhold = false;
    chain.unmined = undefined;
    shown = atHold;
    const m = h.settled.at(-1)!;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
    // The endpoint catches up: success, naming the capture, and nothing more is sent.
    shown = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: capture });
    expect(calls()).toEqual([...h.before, "capture", "void"]);
  }, 30_000);
});

describe("x402/batch-settlement/eip155: the channel manager's claim and settle", () => {
  const BATCH = BATCH_SETTLEMENT_ADDRESS.toLowerCase() as Hex;
  const VLOGS = pointer<EvmLog[]>(lcpVector("x402-batch-settlement"), "/EB7/fullCall/receipt/logs");
  const CHANNEL_CREATED = VLOGS[3]!.topics[0]!.toLowerCase() as Hex;
  const DEPOSITED = VLOGS[4]!.topics[0]!.toLowerCase() as Hex;
  type Config = { payer: Hex; payerAuthorizer: Hex; receiver: Hex; receiverAuthorizer: Hex; token: Hex; withdrawDelay: number; salt: Hex };
  const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
  const call = (input: Hex) => {
    try {
      return decodeFunctionData({ abi: batchSettlementABI, data: input });
    } catch {
      return undefined;
    }
  };
  let chain: EvmChain;
  const calls = () => chain.sent.filter((t) => t.to === BATCH).map((t) => call(t.input)?.functionName);
  /** A channel contract call, or each call a `multicall` makes, in order. */
  const inner = (input: Hex) => {
    const d = call(input);
    return d?.functionName === "multicall" ? (d.args as unknown as [Hex[]])[0].map(call) : [d];
  };

  /** The channel contract's state as the transactions the stub received leave it. */
  function fold() {
    const channels = new Map<string, { balance: bigint; claimed: bigint }>();
    const receivers = new Map<string, { claimed: bigint; settled: bigint }>();
    const rk = (r: string, t: string) => `${r.toLowerCase()}|${t.toLowerCase()}`;
    for (const d of chain.sent.flatMap((t) => (t.to === BATCH ? inner(t.input) : []))) {
      if (d?.functionName === "deposit") {
        const [config, amount] = d.args as unknown as [Config, bigint];
        const id = computeChannelId(config as never, NETWORK).toLowerCase();
        const c = channels.get(id) ?? { balance: 0n, claimed: 0n };
        channels.set(id, { ...c, balance: c.balance + amount });
      } else if (d?.functionName === "claimWithSignature") {
        for (const k of (d.args as unknown as [{ voucher: { channel: Config }; totalClaimed: bigint }[]])[0]) {
          const id = computeChannelId(k.voucher.channel as never, NETWORK).toLowerCase();
          const c = channels.get(id) ?? { balance: 0n, claimed: 0n };
          if (k.totalClaimed <= c.claimed) continue;
          const r = receivers.get(rk(k.voucher.channel.receiver, k.voucher.channel.token)) ?? { claimed: 0n, settled: 0n };
          receivers.set(rk(k.voucher.channel.receiver, k.voucher.channel.token), { ...r, claimed: r.claimed + (k.totalClaimed - c.claimed) });
          channels.set(id, { ...c, claimed: k.totalClaimed });
        }
      } else if (d?.functionName === "refundWithSignature") {
        const [config, amount] = d.args as unknown as [Config, bigint];
        const id = computeChannelId(config as never, NETWORK).toLowerCase();
        const c = channels.get(id) ?? { balance: 0n, claimed: 0n };
        channels.set(id, { ...c, balance: c.balance - amount });
      } else if (d?.functionName === "settle") {
        const [receiver, token] = d.args as unknown as [Hex, Hex];
        const r = receivers.get(rk(receiver, token));
        if (r !== undefined) receivers.set(rk(receiver, token), { ...r, settled: r.claimed });
      }
    }
    return { channels, receivers, rk };
  }

  /** Whether a gas key made `bare` gives x402's receipt and no more, from now on. */
  let bareReceipts = true;

  async function channelSettler(waitMs?: number, bare = false): Promise<Settler> {
    chain = chainOf(Math.floor(Date.now() / 1000), [USDC, PERMIT2, BATCH_SETTLEMENT_ADDRESS, ERC3009_DEPOSIT_COLLECTOR_ADDRESS]);
    const base = chain.logsOf;
    chain.logsOf = (to, input) => {
      if (to.toLowerCase() !== BATCH) return base(to, input);
      const d = call(input);
      if (d?.functionName === "multicall") {
        // The contract's `Refunded` for each refund the multicall makes, as its code emits it.
        return inner(input).flatMap((r) => {
          if (r?.functionName !== "refundWithSignature") return [];
          const [config, amount] = r.args as unknown as [Config, bigint];
          const id = computeChannelId(config as never, NETWORK).toLowerCase() as Hex;
          const topics = encodeEventTopics({ abi: batchSettlementABI, eventName: "Refunded", args: { channelId: id, sender: config.payer } }) as Hex[];
          return [{ address: BATCH, topics, data: encodeAbiParameters([{ type: "uint128" }], [amount]) }];
        });
      }
      if (d?.functionName !== "deposit") return d === undefined ? undefined : [];
      const [config, amount, collector, collectorData] = d.args as unknown as [Config, bigint, Hex, Hex];
      const id = computeChannelId(config as never, NETWORK).toLowerCase() as Hex;
      const [, , salt] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes" }], collectorData);
      const nonce = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [id, salt]));
      const balance = fold().channels.get(id)?.balance ?? amount;
      const created: EvmLog[] =
        balance === amount
          ? [
              {
                address: BATCH,
                topics: [CHANNEL_CREATED, id],
                data: encodeAbiParameters(
                  [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }],
                  [config.payer, config.payerAuthorizer, config.receiver, config.receiverAuthorizer, config.token, BigInt(config.withdrawDelay), config.salt],
                ),
              },
            ]
          : [];
      return [
        { address: config.token.toLowerCase() as Hex, topics: [AUTHORIZATION_USED_TOPIC, word(config.payer), nonce], data: "0x" },
        transferLog(config.token, config.payer, collector, amount),
        transferLog(config.token, collector, BATCH, amount),
        ...created,
        { address: BATCH, topics: [DEPOSITED, id, word(config.payer)], data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [amount, balance]) },
      ];
    };
    chain.answers = (to, input) => {
      const d = to.toLowerCase() === BATCH ? call(input) : undefined;
      if (d === undefined) return undefined;
      const s = fold();
      if (d.functionName === "channels") {
        const c = s.channels.get(String((d.args as readonly unknown[])[0]).toLowerCase());
        return encodeFunctionResult({ abi: batchSettlementABI, functionName: "channels", result: [c?.balance ?? 0n, c?.claimed ?? 0n] as never });
      }
      if (d.functionName === "receivers") {
        const [r, t] = d.args as unknown as [Hex, Hex];
        const v = s.receivers.get(s.rk(r, t));
        return encodeFunctionResult({ abi: batchSettlementABI, functionName: "receivers", result: [v?.claimed ?? 0n, v?.settled ?? 0n] as never });
      }
      return undefined;
    };
    node = await evmNode(chain);
    const signer = gasKey(node.url, GAS_KEY);
    if (waitMs !== undefined) {
      // A receipt wait that outlasts what happens beside it, as x402's 180 s wait does.
      const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
      Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: waitMs }) });
    }
    if (bare) {
      // A gas key whose receipt is x402's `FacilitatorEvmSigner` receipt and no more: its status and its logs.
      const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
      Object.assign(signer, {
        waitForTransactionReceipt: async (a: { hash: Hex }) => {
          const r = await client.waitForTransactionReceipt({ ...a, timeout: waitMs ?? 2_000 });
          return bareReceipts ? { status: r.status, logs: r.logs } : r;
        },
      });
    }
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["batch-settlement"] }] });
    return settler;
  }

  it("never answers the manager's claim success on another transaction's receipt where the node dropped the claim and another transaction of the gas key took its nonce, and sends the claim again on its next call, claimed once", async () => {
    const s = await channelSettler(10_000);
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
    expect(await server.settlePayment(payment, option!)).toMatchObject({ success: true });
    expect(calls()).toEqual(["deposit"]);
    // The manager's claim, kept rather than sent, so that the test presents it.
    const kept: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    // The manager reads the kept claim's failure as a failed claim.
    await expect(scheme.createChannelManager(facilitatorOf(s, kept, true) as never, NETWORK, USDC as Hex).claim()).rejects.toThrow("Claim failed: kept");
    const claim = kept.at(-1)!;
    // Another account the gas key pays, whose call succeeds.
    const OTHER = `0x${"11".repeat(20)}` as Hex;
    const logs = chain.logsOf;
    chain.logsOf = (to, input) => (to.toLowerCase() === OTHER ? [] : logs(to, input));
    chain.withhold = true;
    const first = s.settle(claim.payload, claim.requirements);
    // Until the class's wait has looked the claim up by its hash after its first look for a receipt.
    for (let i = 0; i < 500; i++) {
      const m = chain.methods;
      const receipt = m.indexOf("eth_getTransactionReceipt", m.lastIndexOf("eth_sendRawTransaction"));
      if (chain.sent.length === 2 && receipt >= 0 && m.lastIndexOf("eth_getTransactionByHash") > receipt) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const held = chain.sent[1]!;
    expect(calls()).toEqual(["deposit", "claimWithSignature"]);
    // The node drops the claim; another transaction of the gas key is signed at its nonce and mined.
    chain.evicted = new Set([held.hash]);
    chain.sent.splice(1, 1);
    chain.withhold = false;
    chain.deeper = 2n;
    await gasKey(node!.url, GAS_KEY).sendTransaction({ to: OTHER, data: "0x" });
    expect(chain.sent[1]!.nonce).toBe(held.nonce);
    const answer = await first;
    expect(answer).not.toMatchObject({ success: true });
    expect(answer).toMatchObject({ errorReason: "settlement_pending", transaction: held.hash });
    // The manager's claim again: the class simulates it and sends it, and it is claimed once.
    expect(await s.settle(claim.payload, claim.requirements)).toMatchObject({ success: true });
    expect(calls()).toEqual(["deposit", "claimWithSignature"]);
    expect(fold().receivers.get(`${payTo.toLowerCase()}|${USDC.toLowerCase()}`)).toEqual({ claimed: 1000n, settled: 0n });
    // A claim is kept as no pending settlement: nothing the waits noted of it stays in the module's state.
    expect((await s.state()).filter((r) => r.key.startsWith("sent-at:"))).toEqual([]);
  });

  it("leaves a channel deposit whose transaction the node dropped, and whose nonce another transaction of the gas key took, settlement_pending on every repeat, sending nothing again: the core does not give a deposit's repeat back to the class", async () => {
    const s = await channelSettler(10_000);
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    const OTHER = `0x${"11".repeat(20)}` as Hex;
    const logs = chain.logsOf;
    chain.logsOf = (to, input) => (to.toLowerCase() === OTHER ? [] : logs(to, input));
    chain.withhold = true;
    const first = server.settlePayment(payment, option!).catch((e: unknown) => ({ thrown: String(e) }));
    for (let i = 0; i < 500; i++) {
      const m = chain.methods;
      const receipt = m.indexOf("eth_getTransactionReceipt", m.lastIndexOf("eth_sendRawTransaction"));
      if (chain.sent.length === 1 && receipt >= 0 && m.lastIndexOf("eth_getTransactionByHash") > receipt) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const held = chain.sent[0]!;
    expect(calls()).toEqual(["deposit"]);
    // The node drops the deposit; another transaction of the gas key takes its nonce, and is mined and finalized.
    chain.evicted = new Set([held.hash]);
    chain.sent.splice(0, 1);
    chain.withhold = false;
    chain.deeper = 2n;
    await gasKey(node!.url, GAS_KEY).sendTransaction({ to: OTHER, data: "0x" });
    expect(chain.sent[0]!.nonce).toBe(held.nonce);
    await first;
    const deposit = settled.at(-1)!;
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 6_000);
      expect(await s.settle(deposit.payload, deposit.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    }
    // Nothing sent again: the gas key's only transaction is the other one.
    expect(chain.sent.map((t) => t.hash)).not.toContain(held.hash);
    expect(chain.sent).toHaveLength(1);
    expect((await s.state()).filter((r) => r.key.startsWith("sent-at:"))).toEqual([]);
  });

  it("answers a mined channel deposit success where the gas key gives a receipt of x402's own shape, its status and logs, and no transaction hash", async () => {
    bareReceipts = true;
    const s = await channelSettler(2_000, true);
    // The node's finalized mark trails its head, as every network's does.
    chain.finalized = 1000n;
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
    const deposit = await server.settlePayment(payment, option!);
    expect(calls()).toEqual(["deposit"]);
    expect(deposit).toMatchObject({ success: true, transaction: chain.sent[0]!.hash });
  });

  it("answers the manager's mined claim success where the gas key gives a receipt of x402's own shape, its status and logs, and no transaction hash", async () => {
    // The deposit is answered on a receipt that names its transaction; the claim's receipt is x402's and no more.
    bareReceipts = false;
    const s = await channelSettler(2_000, true);
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
    expect(await server.settlePayment(payment, option!)).toMatchObject({ success: true });
    expect(calls()).toEqual(["deposit"]);
    bareReceipts = true;
    chain.finalized = 1001n;
    const kept: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    await expect(scheme.createChannelManager(facilitatorOf(s, kept, true) as never, NETWORK, USDC as Hex).claim()).rejects.toThrow("Claim failed: kept");
    const claim = kept.at(-1)!;
    // The manager's claim, and its repeats as a manager whose claim was not answered success makes them.
    const answers: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 6_000);
      const a = await s.settle(claim.payload, claim.requirements);
      answers.push({ success: a.success, ...(a.success ? {} : { errorReason: a.errorReason }) });
    }
    console.log(`claim answers: ${JSON.stringify(answers)}; calls sent: ${JSON.stringify(calls())}`);
    // The first is mined, and the released settler answers it success: a manager then presents it no more. (The stub's
    // contract takes a claim presented again; what was sent for each presentation is printed above, not asserted.)
    expect.soft(answers[0]).toEqual({ success: true });
    expect(fold().receivers.get(`${payTo.toLowerCase()}|${USDC.toLowerCase()}`)).toEqual({ claimed: 1000n, settled: 0n });
  });

  it("settles the manager's claim of the payer's latest voucher and its settle in each round on one channel, and sends nothing for a claim no receiver authorizer signed", async () => {
    const s = await channelSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    // The payer opens the channel and signs vouchers of 1000, 2000 and 3000.
    const client = new BatchClient(payer as never);
    for (let n = 0; n < 3; n++) {
      const signed = await client.createPaymentPayload(2, option as never);
      const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
      expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
      const answer = await server.settlePayment(payment, option!);
      expect(answer).toMatchObject({ success: true });
      await (client as unknown as { schemeHooks: { onPaymentResponse(c: unknown): Promise<unknown> } }).schemeHooks.onPaymentResponse({
        settleResponse: answer,
        paymentPayload: payment,
        requirements: option,
      });
    }
    expect(calls()).toEqual(["deposit"]);

    const manager = scheme.createChannelManager(facilitatorOf(s, settled) as never, NETWORK, USDC as Hex);
    await manager.claim();
    const claim = settled.at(-1)!;
    expect(claim.requirements.amount).toBe("0");
    expect((claim.payload.payload as { type: string; claims: { totalClaimed: string }[] }).claims.map((c) => c.totalClaimed)).toEqual(["3000"]);
    expect(calls()).toEqual(["deposit", "claimWithSignature"]);
    await manager.settle();
    expect(calls()).toEqual(["deposit", "claimWithSignature", "settle"]);
    expect(fold().receivers.get(`${payTo.toLowerCase()}|${USDC.toLowerCase()}`)).toEqual({ claimed: 3000n, settled: 3000n });

    // A second round on the same channel: a voucher, then the manager's claim and settle again, whose settle is the
    // same message as the first round's.
    const signed = await client.createPaymentPayload(2, option as never);
    const fourth = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.settlePayment(fourth, option!)).toMatchObject({ success: true });
    await manager.claim();
    await manager.settle();
    expect(calls()).toEqual(["deposit", "claimWithSignature", "settle", "claimWithSignature", "settle"]);
    expect(fold().receivers.get(`${payTo.toLowerCase()}|${USDC.toLowerCase()}`)).toEqual({ claimed: 4000n, settled: 4000n });
    // With nothing claimed and unsettled, the class sends nothing for a settle.
    expect(await s.settle(settled.at(-1)!.payload, settled.at(-1)!.requirements)).toMatchObject({ success: false, transaction: "" });
    // A claim with no receiver authorizer's signature: the settler holds no authorizer key, and its class refuses it.
    const { claimAuthorizerSignature: _signed, ...unsigned } = claim.payload.payload as Record<string, unknown>;
    const refused = await s.settle({ ...claim.payload, payload: unsigned }, claim.requirements);
    expect(refused).toMatchObject({ success: false, transaction: "" });
    expect(refused.errorReason).not.toMatch(/^invalid_(payload|payment_requirements|transaction_state)$/);
    // At /verify the class's own `verify` answers a claim, as it does without the settler.
    const other = { ...(claim.payload.payload as Record<string, unknown>), claimAuthorizerSignature: `0x${"11".repeat(65)}` };
    expect(await s.verify({ ...claim.payload, payload: other }, claim.requirements)).toMatchObject({ isValid: false, invalidReason: "invalid_batch_settlement_evm_payload_type" });
    expect(await s.verify(claim.payload, claim.requirements)).toMatchObject({ isValid: false, invalidReason: "invalid_batch_settlement_evm_payload_type" });
    expect(calls()).toEqual(["deposit", "claimWithSignature", "settle", "claimWithSignature", "settle"]);
  });

  it("settles the refund the manager sends for an idle channel, its claim and refund in one call, once: a repeat is answered from its row", async () => {
    const s = await channelSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    for (let n = 0; n < 3; n++) {
      const signed = await client.createPaymentPayload(2, option as never);
      const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
      expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
      const answer = await server.settlePayment(payment, option!);
      expect(answer).toMatchObject({ success: true });
      await (client as unknown as { schemeHooks: { onPaymentResponse(c: unknown): Promise<unknown> } }).schemeHooks.onPaymentResponse({
        settleResponse: answer,
        paymentPayload: payment,
        requirements: option,
      });
    }
    const deposited = fold().channels.values().next().value!.balance;
    const before = (await s.rows()).length;
    // The manager refunds what the payer deposited above the vouchers it was charged, claiming those in the same call.
    const manager = scheme.createChannelManager(facilitatorOf(s, settled) as never, NETWORK, USDC as Hex);
    const refunded = await manager.refundIdleChannels({ idleSecs: 0 });
    expect(refunded).toEqual([{ channel: expect.any(String), transaction: chain.sent.at(-1)!.hash }]);
    const refund = settled.at(-1)!;
    expect((refund.payload.payload as { type: string }).type).toBe("refund");
    expect(refund.requirements.amount).toBe("0");
    expect(calls()).toEqual(["deposit", "multicall"]);
    expect(inner(chain.sent.at(-1)!.input).map((d) => d?.functionName)).toEqual(["claimWithSignature", "refundWithSignature"]);
    expect([...fold().channels.values()]).toEqual([{ balance: 3000n, claimed: 3000n }]);
    expect(deposited - 3000n).toBe(BigInt((refund.payload.payload as { amount: string }).amount));
    // The same refund again: its row is final, and nothing is sent.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    expect(calls()).toEqual(["deposit", "multicall"]);
    // The refund is its own row, by the digest of its signed payload, final.
    expect((await s.rows()).slice(before).map((x) => [JSON.parse(x.key)[0], x.final])).toEqual([["digest", true]]);
  });

  for (const [what, alter] of [
    ["its Refunded names another channel", "channel"],
    ["its Refunded comes from another contract", "address"],
    ["it holds no Refunded", "none"],
    ["its receipt's block, read again for its logs, is another than the one shown on the finalized chain", "block"],
  ] as const) {
    it(`keeps a refund the chain mined with status 1, whose first answer was lost, pending once finalized where ${what}`, async () => {
      const s = await channelSettler();
      const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
      const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
      const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
      await server.initialize();
      const [option] = await server.buildPaymentRequirements({
        scheme: "batch-settlement",
        payTo,
        price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
        network: NETWORK,
        maxTimeoutSeconds: 3600,
      } as never);
      const client = new BatchClient(payer as never);
      const signed = await client.createPaymentPayload(2, option as never);
      const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
      expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
      const answer = await server.settlePayment(payment, option!);
      expect(answer).toMatchObject({ success: true });
      await (client as unknown as { schemeHooks: { onPaymentResponse(c: unknown): Promise<unknown> } }).schemeHooks.onPaymentResponse({ settleResponse: answer, paymentPayload: payment, requirements: option });
      // The multicall's logs, altered: the Refunded of another channel, from another contract, or none at all.
      const base = chain.logsOf;
      chain.logsOf = (to, input) => {
        const logs = base(to, input);
        if (to.toLowerCase() !== BATCH || call(input)?.functionName !== "multicall" || logs === undefined) return logs;
        if (alter === "none") return [];
        if (alter === "address") return logs.map((l) => ({ ...l, address: USDC.toLowerCase() as Hex }));
        if (alter === "channel") return logs.map((l) => ({ ...l, topics: [l.topics[0]!, `0x${"77".repeat(32)}` as Hex, ...l.topics.slice(2)] }));
        return logs;
      };
      chain.finalized = 1000n;
      chain.withhold = true;
      const manager = scheme.createChannelManager(facilitatorOf(s, settled) as never, NETWORK, USDC as Hex);
      await manager.refundIdleChannels({ idleSecs: 0 }).catch(() => undefined);
      const refund = settled.at(-1)!;
      expect((refund.payload.payload as { type: string }).type).toBe("refund");
      const mined = chain.sent.at(-1)!.hash;
      chain.withhold = false;
      chain.finalized = undefined;
      if (alter === "block") {
        // Every second lookup of its receipt (the one for its logs, after the proof of its block) answers another block.
        let n = 0;
        chain.hook = async (method, params) => {
          if (method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== mined) return;
          n += 1;
          chain.receiptMore = n % 2 === 0 ? { blockHash: `0x${"66".repeat(32)}` as Hex } : undefined;
        };
      }
      for (let i = 0; i < 2; i++) {
        expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: mined });
      }
      chain.hook = undefined;
      chain.receiptMore = undefined;
      expect(calls()).toEqual(["deposit", "multicall"]);
    });
  }

  it("answers a refund the chain mined and executed, whose first answer was lost, success naming it once its block is finalized, and sends nothing for a repeat", async () => {
    const s = await channelSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
    const answer = await server.settlePayment(payment, option!);
    expect(answer).toMatchObject({ success: true });
    await (client as unknown as { schemeHooks: { onPaymentResponse(c: unknown): Promise<unknown> } }).schemeHooks.onPaymentResponse({ settleResponse: answer, paymentPayload: payment, requirements: option });
    // The refund's answer is lost: the node takes it and mines it, executed with the channel's Refunded, while the class's
    // wait for its receipt sees none; its block is above the finalized one.
    chain.finalized = 1000n;
    chain.withhold = true;
    const manager = scheme.createChannelManager(facilitatorOf(s, settled) as never, NETWORK, USDC as Hex);
    await manager.refundIdleChannels({ idleSecs: 0 }).catch(() => undefined);
    const refund = settled.at(-1)!;
    expect((refund.payload.payload as { type: string }).type).toBe("refund");
    const executed = chain.sent.at(-1)!.hash;
    expect(calls()).toEqual(["deposit", "multicall"]);
    chain.withhold = false;
    // Above the finalized block: pending, naming it.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: executed });
    // Its receipt from a node on another fork: not final.
    chain.finalized = undefined;
    chain.forked = new Set([executed]);
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: executed });
    chain.forked = undefined;
    // On the finalized chain: success, naming it, and the row final.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: true, transaction: executed });
    // The row is final: a repeat is answered from it, and nothing is sent.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    expect(calls()).toEqual(["deposit", "multicall"]);
  });

  // A revert moves nothing and consumes nothing, so it fails nothing at any depth (read-status rule 12's
  // transaction-failed needs a failed result that consumed the single-use value): the refund stays settlement_pending.
  it("answers a refund the chain mined and reverted settlement_pending, naming it, at any depth, and sends nothing for a repeat", async () => {
    const s = await channelSettler();
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const scheme = new BatchServer(payTo, { receiverAuthorizerSigner: authorizer as never });
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [option] = await server.buildPaymentRequirements({
      scheme: "batch-settlement",
      payTo,
      price: { amount: "1000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 3600,
    } as never);
    const client = new BatchClient(payer as never);
    const signed = await client.createPaymentPayload(2, option as never);
    const payment = { x402Version: 2, accepted: option!, payload: signed.payload } as PaymentPayload;
    expect(await server.verifyPayment(payment, option!)).toMatchObject({ isValid: true });
    const answer = await server.settlePayment(payment, option!);
    expect(answer).toMatchObject({ success: true });
    await (client as unknown as { schemeHooks: { onPaymentResponse(c: unknown): Promise<unknown> } }).schemeHooks.onPaymentResponse({ settleResponse: answer, paymentPayload: payment, requirements: option });
    // The channel contract executes the refund's call and reverts (its receipt's status 0), in a block above the
    // finalized one.
    const base = chain.logsOf;
    chain.logsOf = (to, input) => (to.toLowerCase() === BATCH && call(input)?.functionName === "multicall" ? undefined : base(to, input));
    chain.finalized = 1000n;
    const manager = scheme.createChannelManager(facilitatorOf(s, settled) as never, NETWORK, USDC as Hex);
    await manager.refundIdleChannels({ idleSecs: 0 }).catch(() => undefined);
    const refund = settled.at(-1)!;
    expect((refund.payload.payload as { type: string }).type).toBe("refund");
    const reverted = chain.sent.at(-1)!.hash;
    expect(calls()).toEqual(["deposit", "multicall"]);
    // Above the finalized block its fate is not yet final: pending, naming it.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: reverted });
    chain.finalized = undefined;
    // The receipt answered from a node on another fork, its block not the finalized chain's at that number: not final.
    chain.forked = new Set([reverted]);
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: reverted });
    chain.forked = undefined;
    // At the finalized block, and 3,000 blocks below it on a node without EIP-2935: still pending, naming it, on every
    // repeat, the row live.
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: reverted });
    chain.deeper = 3_000n;
    for (let i = 0; i < 4; i++) {
      expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: reverted });
    }
    expect((await s.rows()).filter((r) => r.transaction?.toLowerCase() === reverted.toLowerCase()).map((r) => r.final)).toEqual([false]);
    expect(calls()).toEqual(["deposit", "multicall"]);
  });
});
