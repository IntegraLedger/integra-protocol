// What the read of an auth-capture escrow message (a capture, void or refund) answers, and what the module sends for it
// again, where the node's answers are late, missing or a block behind: the escrow's events by their real topics; a
// message its own transaction executed, never refused for good on a lookup that found nothing; the position at issue
// the hold's option states, from which the escrow's events are read, and a message under an option that states none; a
// mined transaction whose receipt the node no longer shows; a call the node dropped
// for its price; a replacement's fee against the fee budget; and the checks of an event against its message.
// Built as test/evm-later.test.ts builds its cases: x402's own client, server scheme and lifecycle manager
// (@x402/evm 2.31.0) over the settler's HTTP surface, on the stub node of evm-node.ts, which runs no EVM, behind a
// relay that can answer one call late, as an endpoint over several nodes does.
import { readFileSync } from "node:fs";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { AUTH_CAPTURE_ESCROW_ADDRESS, EIP3009_TOKEN_COLLECTOR_ADDRESS, PERMIT2_TOKEN_COLLECTOR_ADDRESS } from "@x402/evm";
import { AuthCaptureEvmScheme as AuthCaptureClient } from "@x402/evm/auth-capture/client";
import { AuthCaptureEvmScheme as AuthCaptureServer } from "@x402/evm/auth-capture/server";
import { InMemoryAuthCaptureDelegatedAuthStorage } from "@x402/evm/auth-capture/facilitator";
import pg from "pg";
import { bytesToHex, createPublicClient, http, hashTypedData, hexToBytes, serializeSignature, decodeAbiParameters, encodeAbiParameters, encodeEventTopics, keccak256, parseAbi, parseAbiParameters, parseTransaction, toFunctionSelector, toHex, type Hex } from "viem";
import { privateKeyToAccount, toAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, settlerOf, type Settler } from "./evm-support.js";
import { RawBody, stub, type Stub } from "./support.js";
import { escrowRead } from "../src/modules/evm/escrow.js";
import { evmReader } from "../src/modules/evm/node.js";
import type { X402Payment } from "../src/module.js";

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
let relay: Stub | undefined;
let settler: Settler | undefined;
/** Where set, what the relay answers in place of the node's own result for a call; a throw is answered as the node's error. */
let rewrite: ((method: string, params: unknown[], result: unknown) => unknown) | undefined;
/** Where set, the reason the endpoint refuses a signed transaction with, taking nothing; undefined where it takes it. */
let refuseSend: ((raw: Hex) => string | undefined) | undefined;
afterEach(async () => {
  await settler?.close();
  await relay?.close();
  await node?.close();
  settler = node = relay = undefined;
  rewrite = refuseSend = undefined;
}, 60_000);

/** An endpoint in front of the node at `url`: each call goes to the node, and its answer back through `rewrite`. */
async function relayOf(url: string): Promise<Stub> {
  return stub(async (_path, body) => {
    const b = body as { id: number; method: string; params?: unknown[] };
    const error = (message: string) => ({ jsonrpc: "2.0", id: b.id, error: { code: -32000, message } });
    if (b.method === "eth_sendRawTransaction") {
      const why = refuseSend?.(b.params![0] as Hex);
      if (why !== undefined) return error(why);
    }
    const text = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).text();
    let answer: { result?: unknown };
    try {
      answer = JSON.parse(text) as { result?: unknown };
    } catch {
      return new RawBody(text);
    }
    if (rewrite === undefined || !("result" in answer)) return answer;
    try {
      return { ...answer, result: await rewrite(b.method, b.params ?? [], answer.result) };
    } catch (e) {
      return error(e instanceof Error ? e.message : String(e));
    }
  });
}

/**
 * The settler as x402's resource server takes a facilitator, each /settle it is given kept as sent. `extra`, where
 * given, is added to the requirements of each call, as a caller adds the members of the option the hold answered that
 * x402's lifecycle manager does not carry into a later message's requirements.
 */
function facilitatorOf(s: Settler, settled: { payload: PaymentPayload; requirements: PaymentRequirements }[], keep = false, extra?: Record<string, unknown>) {
  const of = (q: PaymentRequirements): PaymentRequirements => (extra === undefined ? q : { ...q, extra: { ...q.extra, ...extra } });
  return {
    getSupported: () => s.supported(),
    verify: (p: PaymentPayload, q: PaymentRequirements) => s.verify(p, of(q)),
    settle: (p: PaymentPayload, given: PaymentRequirements) => {
      const q = of(given);
      settled.push({ payload: structuredClone(p), requirements: structuredClone(q) });
      // `keep`: the message is kept, not sent, and the caller told it failed.
      return keep ? Promise.resolve({ success: false, errorReason: "kept", transaction: "", network: q.network }) : s.settle(p, q);
    },
  };
}

/** The escrow's logs, recorded from its Base Sepolia bytecode on a local node. */
const RECORDED = JSON.parse(readFileSync(new URL("./fixtures/base-sepolia-escrow-logs.json", import.meta.url), "utf8")) as {
  chainId: number;
  escrow: Hex;
  paymentInfoHash: Hex;
  steps: { name: "authorize" | "capture" | "refund" | "void"; input: Hex; logs: EvmLog[] }[];
};

describe("x402/auth-capture/eip155: the escrow's read of a later message where the node's answers are late or missing", () => {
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
  /** Where set, the gas key signs every transaction at its own next nonce, whatever nonce the request names. */
  let nonceIgnored = false;
  /** Where set, a request that names a nonce is signed by another account, as it is asked otherwise. */
  let otherAccount = false;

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
    nonceIgnored = false;
    otherAccount = false;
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
    relay = await relayOf(node.url);
    const key = gasKey(relay.url, GAS_KEY);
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
        if (otherAccount && r.nonce !== undefined) {
          return privateKeyToAccount(keccak256(toHex("evm-later:another-signing-account"))).signTransaction({ type: "eip1559", chainId: chain.chainId, nonce: r.nonce, gas: r.gas ?? 300_000n, maxFeePerGas: r.maxFeePerGas!, maxPriorityFeePerGas: r.maxPriorityFeePerGas!, to: r.to, data: r.data });
        }
        const { nonce: _named, ...unnumbered } = r;
        const signed = await key.signTransaction({ ...(nonceIgnored ? unnumbered : r), ...fees });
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
      const client = createPublicClient({ transport: http(relay.url, { retryCount: 0 }), pollingInterval: 20 });
      Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: wait.receiptMs }) });
    }
    settler = await settlerOf(
      { evm: [{ network: NETWORK, rpc: relay.url, signer, schemes: ["auth-capture"], ...(authCapture ? { authCapture } : {}) }] },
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
  /**
   * The position at issue the hold's option states: the stub chain's head before anything is sent, block 1000, and its
   * hash as the stub names it, the seller's statement that nothing of the payment lies at or before it.
   */
  const ISSUED = { number: "1000", hash: keccak256(`0x${(1000).toString(16).padStart(64, "0")}`) };
  /**
   * A held payment, its manager on the settler, and the escrow message `step` (a refund after a full capture). The hold's
   * option states `ISSUED` as its position at issue, unless `stated` is false; the caller carries it into each later
   * message's requirements where `carried`, and where not, the requirements are x402's lifecycle manager's own, which
   * state none, as a stock deployment sends them.
   */
  async function held(step: "capture" | "void" | "refund", signer: typeof authorizer | typeof reSigning | "delegated" = authorizer, stated = true, carried = stated) {
    // A delegated receiver authorizer: the class signs each later message for it, its key the settler's configuration.
    const delegated =
      signer === "delegated"
        ? { authorizerSigner: authorizer, resolveCallerIdentity: async () => "the-seller", delegatedAuthStorage: new InMemoryAuthCaptureDelegatedAuthStorage(), onStorageError: () => {} }
        : {};
    const s = await escrowSettler({ refundFunding: true, ...delegated });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred", ...(stated ? { legalContextPosition: ISSUED } : {}) }, settled, signer);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    const [stored] = await r.scheme.getStorage().list();
    // x402's lifecycle manager builds each later message's requirements anew, without the hold option's position: the
    // caller carries it, where the hold's option states one.
    const carry = stated && carried ? { legalContextPosition: ISSUED } : undefined;
    const manager = r.scheme.createLifecycleManager(facilitatorOf(s, settled, false, carry) as never);
    const hash = stored!.paymentInfoHash;
    if (step === "refund") expect(await manager.capture(hash, { amount: "1000000" })).toMatchObject({ success: true });
    const send = () =>
      (step === "capture" ? manager.capture(hash, { amount: "400000" }) : step === "void" ? manager.voidPayment(hash) : manager.refund(hash, { amount: "250000" })) as Promise<{
        success: boolean;
        errorReason?: string;
        transaction: string;
      }>;
    // The manager's message as it would be sent, kept here and not sent.
    const keeping = r.scheme.createLifecycleManager(facilitatorOf(s, settled, true, carry) as never);
    return { s, settled, send, manager, keeping, hash, before: calls() };
  }

  /** Whether an answer is one the caller may take as "not paid, and never will be by this message": neither a success nor pending. */
  const refusal = (a: { success: boolean; errorReason?: string }) => a.success !== true && a.errorReason !== "settlement_pending";
  /** The gas key's address, and another key's, which holds nothing and signs what it is given. */
  const gasAddress = privateKeyToAccount(GAS_KEY).address.toLowerCase() as Hex;
  const other = () => gasKey(relay!.url, key("another-sender"));
  /** A call of the escrow sent by `from`, as it is: signed with a gas limit, so that nothing is estimated for it. */
  const sendAs = async (from: ReturnType<typeof gasKey>, to: string, data: Hex) =>
    from.sendRawTransaction({ serializedTransaction: await from.signTransaction({ to: to as Hex, data, gas: 300_000n }) });
  /** The signed bytes the module keeps for `transaction`, from its durable state. */
  const keptBytes = async (s: Settler, transaction: string): Promise<Hex> => (await s.state()).find((r) => r.key === `signed:${transaction.toLowerCase()}`)!.value as Hex;

  describe("the escrow's events, by the topics its bytecode emits", () => {
    const FIELDS = ["operator", "payer", "receiver", "token", "maxAmount", "preApprovalExpiry", "authorizationExpiry", "refundExpiry", "minFeeBps", "maxFeeBps", "feeReceiver", "salt"] as const;
    const step = (name: "authorize" | "capture" | "refund" | "void") => RECORDED.steps.find((x) => x.name === name)!;
    /** The recorded payment's tuple, as a later message's payload carries it. */
    const paymentInfo = () => {
      const [info] = decodeAbiParameters(parseAbiParameters(INFO), `0x${argWords(step("authorize").input, 0, 12)}`) as unknown as [readonly unknown[]];
      return Object.fromEntries(FIELDS.map((f, i) => [f, String(info[i])]));
    };
    /** A message of the recorded payment, as the escrow's read takes one: no signature is read by it. */
    const message = (body: Record<string, unknown>): X402Payment =>
      ({ payload: { x402Version: 2, payload: { paymentInfo: paymentInfo(), ...body } }, requirements: { scheme: "auth-capture", network: NETWORK, extra: {} } }) as never;
    /** The recorded capture of 400,000, as its call carries it: its fee as an amount, and the fee's receiver. */
    const recordedCapture = (expected: { capturable: string; refundable: string }) => {
      const input = step("capture").input;
      return message({
        type: "capture",
        amount: BigInt(`0x${argWords(input, 12, 13)}`).toString(10),
        feeAmount: BigInt(`0x${argWords(input, 13, 14)}`).toString(10),
        feeReceiver: `0x${argWords(input, 14, 15).slice(24)}`,
        expectedCapturableAmount: expected.capturable,
        expectedRefundableAmount: expected.refundable,
      });
    };
    const recordedRefund = (expected: { capturable: string; refundable: string }) =>
      message({ type: "refund", amount: BigInt(`0x${argWords(step("refund").input, 12, 13)}`).toString(10), expectedCapturableAmount: expected.capturable, expectedRefundableAmount: expected.refundable });
    /** The escrow's amounts for the payment, as the node answers them at every block. */
    let amounts: readonly [boolean, bigint, bigint];
    /** The logs each call's receipt holds, by its input: the recorded ones where a test gives no other. */
    let logsFor: Map<string, EvmLog[]>;
    /** A node whose escrow answers the recorded payment's hash and `amounts`, and emits `logsFor` for each call sent. */
    async function recordedNode(): Promise<{ send: (input: Hex) => Promise<Hex>; read: (p: X402Payment, at: { from?: string; transaction?: string }) => ReturnType<typeof escrowRead> }> {
      expect(RECORDED.escrow).toBe(escrow);
      logsFor = new Map(RECORDED.steps.map((x) => [x.input.toLowerCase(), x.logs]));
      chain = chainOf(Math.floor(Date.now() / 1000), [AUTH_CAPTURE_ESCROW_ADDRESS]);
      chain.logsOf = (_to, input) => logsFor.get(input.toLowerCase()) ?? [];
      chain.answers = (_to, input) => {
        if (input.startsWith(GET_HASH)) return encodeAbiParameters([{ type: "bytes32" }], [RECORDED.paymentInfoHash]);
        if (input.startsWith(PAYMENT_STATE)) return encodeAbiParameters([{ type: "bool" }, { type: "uint120" }, { type: "uint120" }], amounts);
        return undefined;
      };
      node = await evmNode(chain);
      const sender = gasKey(node.url, GAS_KEY);
      return {
        send: (input) => sendAs(sender, escrow, input),
        read: (p, at) => escrowRead(evmReader(NETWORK, node!.url, performance.now() + 10_000), node!.url, [gasAddress], p, { deadline: performance.now() + 10_000, ...at }),
      };
    }

    it("replays a recorded hold inside the searched range: a capture signed against amounts the hold never left is consumed by the hold's own transaction, and not for good while the hold is above the finalized block", async () => {
      const n = await recordedNode();
      // The read's position is the block before the hold: the recorded PaymentAuthorized is the first event searched.
      const from = (1000n + BigInt(chain.sent.length)).toString(10);
      const hold = await n.send(step("authorize").input);
      amounts = [true, 1_000_000n, 0n];
      // The hold as the escrow's bytecode emitted it, topic and data.
      expect(step("authorize").logs[0]!.topics[0]).toBe("0x1c81fb2e3bab27f6bb09bee9a0dddf61600b7cbaf2c12683e4864e0cbdb9d284");
      const p = recordedCapture({ capturable: "2000000", refundable: "0" });
      // Before the hold nothing was collected, so the message was not yet past there; the hold left 1,000,000
      // capturable, below what the message expects, and it is past from then on: the hold is what consumed it.
      expect((await n.read(p, { from })).answer).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: hold });
      // While the hold's block is above the finalized one, nothing is final.
      chain.finalized = BigInt(from);
      expect(await n.read(p, { from })).toMatchObject({ outcome: "live", answer: { state: "pending", reason: "below-mark", transaction: hold } });
    });

    for (const version of ["v1.0", "v1.1"] as const) {
      it(`replays a charge (${version}) inside the searched range: a refund signed against more than the charge left is consumed by the charge's own transaction`, async () => {
        const n = await recordedNode();
        // The escrow's charge event as its declaration encodes one (viem), for the recorded payment: no charge was recorded.
        const tuple = "(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)";
        const fee = version === "v1.0" ? "uint16 feeBps" : "uint256 feeAmount";
        const abi = parseAbi([`event PaymentCharged(bytes32 indexed paymentInfoHash, ${tuple} paymentInfo, uint256 amount, address tokenCollector, ${fee}, address feeReceiver)`]);
        const [topic] = encodeEventTopics({ abi, eventName: "PaymentCharged" });
        const data = `0x${argWords(step("authorize").input, 0, 12)}${encodeAbiParameters(parseAbiParameters(`uint256, address, ${version === "v1.0" ? "uint16" : "uint256"}, address`), [1_000_000n, EIP3009_TOKEN_COLLECTOR_ADDRESS, 0n as never, feeRecipient]).slice(2)}` as Hex;
        const charge = "0xc4a26e00" as Hex;
        logsFor.set(charge, [{ address: escrow as Hex, topics: [topic as Hex, RECORDED.paymentInfoHash], data }]);
        const from = (1000n + BigInt(chain.sent.length)).toString(10);
        const charged = await n.send(charge);
        amounts = [true, 0n, 1_000_000n];
        const p = recordedRefund({ capturable: "0", refundable: "2000000" });
        expect((await n.read(p, { from })).answer).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: charged });
      });
    }

    // A retry's shape: the capture executed (its first send, whose answer was lost) before the claim of its repeat. The
    // settler used to read the head at the claim and replay the escrow's events from there: the amounts there were
    // already past the message, `before-position`, for a capture that executed. The read now replays from the position
    // at issue the hold's option states, before the hold.
    it("replays from the hold option's position at issue a capture that executed before the claim: settled on its own transaction; from the head at the claim, a failed for it", async () => {
      const n = await recordedNode();
      const issued = (1000n + BigInt(chain.sent.length)).toString(10);
      await n.send(step("authorize").input);
      const capture = await n.send(step("capture").input);
      amounts = [true, 600_000n, 400_000n];
      const claimed = (1000n + BigInt(chain.sent.length)).toString(10);
      const p = recordedCapture({ capturable: "1000000", refundable: "0" });
      expect(await n.read(p, { from: claimed })).toMatchObject({ outcome: "final", answer: { state: "failed", reason: "before-position" } });
      expect(await n.read(p, { from: issued })).toMatchObject({ outcome: "final", answer: { state: "settled", transaction: capture } });
    });

    it("counts another transaction's event as the message only where the message's expected amounts stood: a second capture of the same amount and fee is not the first one's event", async () => {
      const n = await recordedNode();
      await n.send(step("authorize").input);
      const from = (1000n + BigInt(chain.sent.length)).toString(10);
      const first = await n.send(step("capture").input);
      const refund = await n.send(step("refund").input);
      amounts = [true, 600_000n, 300_000n];
      // Control: the recorded capture, signed against the amounts the hold left, is the first capture's event.
      expect((await n.read(recordedCapture({ capturable: "1000000", refundable: "0" }), { from })).answer).toMatchObject({ state: "settled", transaction: first });
      // A second capture of 400,000 at the same fee, signed against the amounts the first one left: the first one's
      // event is not its own, and the refund after it is what consumed it.
      expect((await n.read(recordedCapture({ capturable: "600000", refundable: "400000" }), { from })).answer).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: refund });
    });

    /** A recorded log with one 32-byte word of its data replaced. */
    const withWord = (log: EvmLog, i: number, wordHex: string): EvmLog => ({ ...log, data: `0x${log.data.slice(2, 2 + i * 64)}${wordHex}${log.data.slice(2 + (i + 1) * 64)}` as Hex });
    const wordOf = (v: bigint) => v.toString(16).padStart(64, "0");
    const ANOTHER = privateKeyToAccount(key("another-address")).address.toLowerCase();
    const cases: { name: string; of: "capture" | "refund"; change: (log: EvmLog) => EvmLog }[] = [
      { name: "another fee receiver", of: "capture", change: (l) => withWord(l, 2, ANOTHER.slice(2).padStart(64, "0")) },
      { name: "another amount", of: "capture", change: (l) => withWord(l, 0, wordOf(399_999n)) },
      { name: "another payment's hash", of: "capture", change: (l) => ({ ...l, topics: [l.topics[0]!, keccak256(toHex("another payment"))] }) },
      { name: "another contract's address", of: "capture", change: (l) => ({ ...l, address: ANOTHER as Hex }) },
      { name: "another token collector", of: "refund", change: (l) => withWord(l, 1, ANOTHER.slice(2).padStart(64, "0")) },
      { name: "another amount", of: "refund", change: (l) => withWord(l, 0, wordOf(99_999n)) },
    ];
    for (const c of cases) {
      it(`takes the named transaction's event as the ${c.of}'s only where it is the message's own: not one of ${c.name}`, async () => {
        for (const changed of [false, true]) {
          const n = await recordedNode();
          await n.send(step("authorize").input);
          if (c.of === "refund") await n.send(step("capture").input);
          if (changed) logsFor.set(step(c.of).input.toLowerCase(), [c.change(step(c.of).logs[0]!)]);
          const transaction = await n.send(step(c.of).input);
          // The node's amounts are still those the message expects: nothing but the named receipt's event shows it landed.
          amounts = c.of === "capture" ? [true, 1_000_000n, 0n] : [true, 600_000n, 400_000n];
          const p = c.of === "capture" ? recordedCapture({ capturable: "1000000", refundable: "0" }) : recordedRefund({ capturable: "600000", refundable: "400000" });
          const read = await n.read(p, { transaction });
          // Control first: the event as recorded is the message's, and the read answers it settled.
          if (!changed) expect(read.answer, c.name).toMatchObject({ state: "settled", transaction });
          else expect(read.answer, c.name).toMatchObject({ state: "pending", reason: "instrument-live" });
          await node!.close();
          node = undefined;
        }
      });
    }
  });

  /**
   * Whether the answers are those of a message paid once by `transaction`: pending naming it until the success that
   * names it, and after that the record's answer for a row already answered a success, naming it.
   */
  const paidOnceBy = (answers: readonly { success: boolean; errorReason?: string; transaction: string }[], transaction: string): boolean => {
    const at = answers.findIndex((a) => a.success === true);
    return (
      at >= 0 &&
      answers.every((a) => a.transaction === transaction) &&
      answers.slice(0, at).every((a) => a.errorReason === "settlement_pending") &&
      answers.slice(at + 1).every((a) => a.success !== true && a.errorReason === "invalid_transaction_state")
    );
  };

  for (const stale of ["lookups", "lookups-and-finalized"] as const) {
    it(`never makes a capture's row final as failed where the capture's own named transaction executed it after another capture of the payment, and ${stale === "lookups" ? "the lookups by its hash find nothing" : "the lookups by its hash find nothing while the node's finalized block is the one before it"}`, async () => {
      const h = await held("capture");
      // Two captures of the payment, each signed against the amounts the hold left: 400,000 and 300,000.
      await h.keeping.capture(h.hash, { amount: "400000" }).catch(() => undefined);
      const m = h.settled.at(-1)!;
      await h.keeping.capture(h.hash, { amount: "300000" }).catch(() => undefined);
      const second = h.settled.at(-1)!;
      // The second is settled first and lands. The node that answers the class's check of the first is a block behind
      // it, so the first passes its check and is sent at the key's next nonce: the escrow executes it too (it takes any
      // capture of what is still capturable). The answer to its send is lost, and the endpoint's lookups by its hash
      // find nothing for now.
      shown = chain.sent.length;
      expect(await h.s.settle(second.payload, second.requirements)).toMatchObject({ success: true });
      // Where the finalized block trails: it is the other capture's block, and the own capture's block is above it.
      if (stale === "lookups-and-finalized") chain.finalized = 1000n + BigInt(chain.sent.length);
      sendFault = "lost";
      onSent = async () => {
        chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      };
      const answers = [await h.s.settle(m.payload, m.requirements)];
      expect(calls()).toEqual([...h.before, "capture", "capture"]);
      const [earlier, own] = chain.sent.slice(-2);
      expect(BigInt(`0x${argWords(earlier!.input, 12, 13)}`)).toBe(300000n);
      expect(BigInt(`0x${argWords(own!.input, 12, 13)}`)).toBe(400000n);
      expect(own!.nonce).toBe(earlier!.nonce + 1n);
      // Both executed: 700,000 of the hold is captured, 400,000 of it by this message's own transaction, which its row names.
      expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toEqual({ collected: true, capturable: 300000n, refundable: 700000n });
      expect((await h.s.claims()).some((c) => c.sent.includes(own!.hash))).toBe(true);
      // The node's state catches up; the lookups by the first's hash still find nothing.
      shown = undefined;
      answers.push(await h.s.settle(m.payload, m.requirements));
      if (stale === "lookups-and-finalized") {
        // Nothing final is shown of it yet: pending, naming it, and its row open.
        for (const a of answers) expect(a, JSON.stringify(answers)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: own!.hash });
        expect((await h.s.claims()).filter((c) => c.sent.includes(own!.hash))).toMatchObject([{ final: false }]);
        // Its block is finalized; the lookups by its hash still find nothing.
        chain.finalized = undefined;
        answers.push(await h.s.settle(m.payload, m.requirements));
      }
      // The lookups find it again.
      chain.unfound = undefined;
      answers.push(await h.s.settle(m.payload, m.requirements));
      // Never a refusal of a capture that executed: pending, then the success naming it, once.
      expect(paidOnceBy(answers, own!.hash), JSON.stringify(answers)).toBe(true);
      expect((await h.s.claims()).filter((c) => c.sent.includes(own!.hash)), JSON.stringify(answers)).toMatchObject([{ final: true, outcome: "settled" }]);
      expect((await h.s.claims()).filter((c) => c.outcome !== null && c.outcome !== "settled"), JSON.stringify(answers)).toHaveLength(0);
      expect(calls()).toEqual([...h.before, "capture", "capture"]);
    }, 60_000);
  }

  it("keeps a capture pending, naming it, where another sender's capture left its expected amounts and its own transaction, which never reached the node, could still land and execute; and answers it once it did", async () => {
    const h = await held("capture");
    // The capture of 400,000 is signed and named; its send never reaches the node.
    sendFault = "throws";
    const first = await h.send();
    const m = h.settled.at(-1)!;
    const own = (await h.s.claims()).flatMap((c) => c.sent).at(-1)!;
    const raw = await keptBytes(h.s, own);
    expect(calls()).toEqual(h.before);
    // Another sender's capture of 300,000 of the payment lands: the amounts the message expects are left, and 700,000
    // is still capturable, so the escrow would still execute the 400,000.
    const input = parseTransaction(raw).data!;
    const theirs = `${input.slice(0, 10 + 12 * 64)}${(300_000n).toString(16).padStart(64, "0")}${input.slice(10 + 13 * 64)}` as Hex;
    await sendAs(other(), escrow, theirs);
    expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toEqual({ collected: true, capturable: 700000n, refundable: 300000n });
    const answers: { success: boolean; errorReason?: string; transaction: string }[] = [];
    for (let i = 0; i < 2; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    // Nothing is sent for it (its expected amounts no longer stand), and it is not refused for good: its signed
    // transaction's nonce is not taken at the finalized block, and the escrow would execute it.
    expect(calls()).toEqual([...h.before, "capture"]);
    for (const a of answers) expect(a, JSON.stringify([first, ...answers])).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: own });
    expect((await h.s.claims()).filter((c) => c.final && c.outcome !== "settled")).toHaveLength(0);
    // Its same bytes reach a node after all (a pool that still held them), and the escrow executes them.
    await gasKey(relay!.url, GAS_KEY).sendRawTransaction({ serializedTransaction: raw });
    expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toEqual({ collected: true, capturable: 300000n, refundable: 700000n });
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: own });
  }, 60_000);

  it("refuses a capture for good where another sender's void emptied the payment, though its own transaction never reached the node and its nonce is not taken: the amounts at the finalized block let no capture execute", async () => {
    const h = await held("capture");
    sendFault = "throws";
    await h.send();
    const m = h.settled.at(-1)!;
    const own = (await h.s.claims()).flatMap((c) => c.sent).at(-1)!;
    const input = parseTransaction(await keptBytes(h.s, own)).data!;
    // Another sender's void of the payment lands: nothing is capturable any more, and never will be.
    await sendAs(other(), escrow, `${CALL.void}${input.slice(10, 10 + 12 * 64)}` as Hex);
    expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toMatchObject({ capturable: 0n });
    const again = await h.s.settle(m.payload, m.requirements);
    expect(again, JSON.stringify(again)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
    expect((await h.s.claims()).filter((c) => !c.final)).toHaveLength(0);
    expect(calls()).toEqual([...h.before, "void"]);
  }, 60_000);

  for (const kind of ["serves state at the finalized block (control)", "serves state only at its latest block"] as const) {
    it(`refuses a capture for good where another sender's void emptied the payment and its own transaction never reached the node, on an endpoint that ${kind}`, async () => {
      const h = await held("capture");
      sendFault = "throws";
      await h.send();
      const m = h.settled.at(-1)!;
      const own = (await h.s.claims()).flatMap((c) => c.sent).at(-1)!;
      const input = parseTransaction(await keptBytes(h.s, own)).data!;
      await sendAs(other(), escrow, `${CALL.void}${input.slice(10, 10 + 12 * 64)}` as Hex);
      expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toMatchObject({ capturable: 0n });
      // Blocks are mined above the void, and the finalized mark trails the head by a hundred of them, with every
      // transaction sent below it: the void is final.
      chain.deeper = 200n;
      chain.finalized = 1000n + BigInt(chain.sent.length) + 100n;
      if (kind === "serves state only at its latest block") {
        // A node that keeps the state of its latest blocks only: a count or a call at an older block, named by its hash,
        // is refused as such a node refuses it. Blocks, receipts, logs and the latest state are served.
        rewrite = async (method, params, result) => {
          const at = params[1];
          if ((method !== "eth_getTransactionCount" && method !== "eth_call") || typeof at !== "object" || at === null) return result;
          const latest = (await (await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) })).json()) as { result: { hash: string } };
          if ((at as { blockHash?: string }).blockHash?.toLowerCase() === latest.result.hash.toLowerCase()) return result;
          throw new Error("missing trie node 0f4c2a (path ) state is not available");
        };
      }
      const answers: unknown[] = [];
      for (let i = 0; i < 3; i++) answers.push(await h.s.settle(m.payload, m.requirements));
      rewrite = undefined;
      // The capture can never execute: the void that emptied the payment is final. Refused, the row final, nothing sent.
      expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
      expect((await h.s.claims()).filter((c) => !c.final), JSON.stringify(answers)).toHaveLength(0);
      expect(calls()).toEqual([...h.before, "void"]);
    }, 60_000);
  }

  it("keeps a capture pending, naming it, where another sender's capture left 700,000 capturable, on an endpoint that serves state only at its latest block and answers the payment's logs with a void whose transaction the finalized chain does not hold", async () => {
    const h = await held("capture");
    sendFault = "throws";
    await h.send();
    const m = h.settled.at(-1)!;
    const own = (await h.s.claims()).flatMap((c) => c.sent).at(-1)!;
    const input = parseTransaction(await keptBytes(h.s, own)).data!;
    const theirs = `${input.slice(0, 10 + 12 * 64)}${(300_000n).toString(16).padStart(64, "0")}${input.slice(10 + 13 * 64)}` as Hex;
    await sendAs(other(), escrow, theirs);
    chain.deeper = 200n;
    chain.finalized = 1000n + BigInt(chain.sent.length) + 100n;
    const voided = keccak256(toHex("PaymentVoided(bytes32,uint256)"));
    let forged = 0;
    rewrite = async (method, params, result) => {
      // The payment's logs carry, after the other capture's, a void of the payment in the same block by a transaction no
      // block of the chain holds: a node on another fork answers so.
      if (method === "eth_getLogs" && Array.isArray(result) && result.length > 0) {
        const last = result.at(-1) as Record<string, unknown>;
        forged++;
        return [...result, { ...last, topics: [voided, (last["topics"] as string[])[1]], data: `0x${"00".repeat(32)}`, transactionHash: keccak256(toHex("a void on another fork")), logIndex: `0x${(Number(last["logIndex"]) + 1).toString(16)}` }];
      }
      const at = params[1];
      if ((method !== "eth_getTransactionCount" && method !== "eth_call") || typeof at !== "object" || at === null) return result;
      const latest = (await (await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) })).json()) as { result: { hash: string } };
      if ((at as { blockHash?: string }).blockHash?.toLowerCase() === latest.result.hash.toLowerCase()) return result;
      throw new Error("missing trie node 0f4c2a (path ) state is not available");
    };
    const answers: unknown[] = [];
    for (let i = 0; i < 3; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    rewrite = undefined;
    expect(forged).toBeGreaterThanOrEqual(1);
    for (const a of answers) expect(a, JSON.stringify(answers)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: own });
    expect((await h.s.claims()).filter((c) => c.final && c.outcome !== "settled")).toHaveLength(0);
  }, 60_000);

  it("keeps a capture pending, naming it, where another sender's capture left 700,000 capturable and its own transaction never reached the node, on an endpoint that serves state only at its latest block: no void or reclaim shows the amounts at the finalized block let it never execute", async () => {
    const h = await held("capture");
    sendFault = "throws";
    await h.send();
    const m = h.settled.at(-1)!;
    const own = (await h.s.claims()).flatMap((c) => c.sent).at(-1)!;
    const input = parseTransaction(await keptBytes(h.s, own)).data!;
    const theirs = `${input.slice(0, 10 + 12 * 64)}${(300_000n).toString(16).padStart(64, "0")}${input.slice(10 + 13 * 64)}` as Hex;
    await sendAs(other(), escrow, theirs);
    expect(fold(chain.sent.filter((t) => t.to === escrow).map((t) => t.input))).toEqual({ collected: true, capturable: 700000n, refundable: 300000n });
    chain.deeper = 200n;
    chain.finalized = 1000n + BigInt(chain.sent.length) + 100n;
    rewrite = async (method, params, result) => {
      const at = params[1];
      if ((method !== "eth_getTransactionCount" && method !== "eth_call") || typeof at !== "object" || at === null) return result;
      const latest = (await (await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) })).json()) as { result: { hash: string } };
      if ((at as { blockHash?: string }).blockHash?.toLowerCase() === latest.result.hash.toLowerCase()) return result;
      throw new Error("missing trie node 0f4c2a (path ) state is not available");
    };
    const answers: unknown[] = [];
    for (let i = 0; i < 3; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    rewrite = undefined;
    for (const a of answers) expect(a, JSON.stringify(answers)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: own });
    expect((await h.s.claims()).filter((c) => c.final && c.outcome !== "settled")).toHaveLength(0);
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 60_000);

  for (const [stated, carried] of [[true, true], [true, false], [false, false]] as const) {
    it(`${!stated ? "keeps a capture pending, never refused, once the payment's void consumed it, where the hold's option states no position: no block bounds where its events start, and no head is read for one" : carried ? "makes a capture's row final once the payment's void consumed it, its events read from the hold option's position its requirements carry" : "makes a capture's row final once the payment's void consumed it, its requirements x402's manager's, stating no position: its events read from the hold option's position, kept at the hold's settle, which goes once the payment is drained"}`, async () => {
      const h = await held("capture", authorizer, stated, carried);
      const keptIssued = async () => (await h.s.state()).filter((r) => r.key.startsWith("issued-for:")).map((r) => r.value);
      // The hold's settle kept its option's position, where it states one.
      expect(await keptIssued()).toEqual(stated ? [ISSUED.number] : []);
      // The capture is signed and named, and its send never reaches the node.
      sendFault = "throws";
      const first = await h.send();
      const m = h.settled.at(-1)!;
      expect(first, JSON.stringify(first)).toMatchObject({ success: false });
      expect(calls()).toEqual(h.before);
      // The seller voids the payment instead: the void lands, and the capture can never be taken.
      expect(await h.manager.voidPayment(h.hash)).toMatchObject({ success: true });
      expect(calls()).toEqual([...h.before, "void"]);
      const answers: unknown[] = [];
      try {
        for (let i = 0; i < 4; i++) {
          vi.setSystemTime(Date.now() + 3_600_000);
          answers.push(await h.s.settle(m.payload, m.requirements));
        }
      } finally {
        vi.useRealTimers();
      }
      expect(calls()).toEqual([...h.before, "void"]);
      if (stated) {
        // Never pending for good: the row is final, and the capture refused.
        expect((await h.s.claims()).filter((c) => !c.final), JSON.stringify(answers)).toHaveLength(0);
        expect(answers.at(-1)).toMatchObject({ success: false, errorReason: "invalid_transaction_state" });
        // The payment is drained (the void left nothing capturable or refundable): the kept position went with it.
        if (!carried) expect(await keptIssued()).toEqual([]);
      } else {
        // Never refused: the read finds the capture's own transaction nowhere, and searches no events without a start.
        expect(answers.every((a) => !refusal(a as { success: boolean; errorReason?: string })), JSON.stringify(answers)).toBe(true);
        expect((await h.s.claims()).filter((c) => !c.final)).toHaveLength(1);
      }
    }, 60_000);
  }

  it("signs and sends a message whose hold's option states no position, reading no head for one, and settles it by its own transaction, whose answer was lost", async () => {
    const h = await held("capture", authorizer, false);
    // The capture lands; the answer to its send is lost. The module named the transaction before it sent it, and the
    // read of that transaction settles it.
    sendFault = "lost";
    const first = await h.send();
    expect(first, JSON.stringify(first)).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture"]);
    expect((await h.s.claims()).filter((c) => !c.final)).toHaveLength(0);
    expect((await h.s.claims()).filter((c) => c.outcome === "settled")).toHaveLength(2);
  }, 60_000);

  for (const logs of ["answered", "dropped"] as const) {
    it(`answers a capture that landed success where the node shows its transaction mined and no receipt of it, as a node that dropped old receipts does${logs === "dropped" ? ", and no events over the blocks since either" : ""}`, async () => {
      const h = await held("capture");
      // The capture lands; the answer to its send is lost. The node shows the transaction in its block and answers no
      // receipt for it.
      let receipts = 0;
      sendFault = "lost";
      onSent = async () => {
        const landed = chain.sent.at(-1)!.hash;
        rewrite = (method, params, result) => {
          if (method === "eth_getTransactionReceipt" && String(params[0]).toLowerCase() === landed) {
            receipts++;
            return null;
          }
          if (logs === "dropped" && method === "eth_getLogs" && (params[0] as { blockHash?: string }).blockHash === undefined) throw new Error("pruned history unavailable");
          return result;
        };
      };
      const answers = [await h.send()];
      const landed = chain.sent.at(-1)!;
      const m = h.settled.at(-1)!;
      answers.push(await h.s.settle(m.payload, m.requirements));
      expect(receipts).toBeGreaterThanOrEqual(1);
      expect(paidOnceBy(answers, landed.hash), JSON.stringify(answers)).toBe(true);
      expect(calls()).toEqual([...h.before, "capture"]);
    }, 60_000);
  }

  it("takes no other transaction's event as the proof that its own executed, where the node shows its own mined and no receipt of it: the answer names the transaction whose event it is", async () => {
    const h = await held("capture");
    // The capture's own transaction is mined and the escrow reverts it; the answer to its send is lost, and the endpoint
    // does not show it yet.
    revertNext = "capture";
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
    };
    const first = await h.send();
    const own = chain.sent.at(-1)!;
    expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: own.hash });
    const m = h.settled.at(-1)!;
    chain.unfound = undefined;
    // Another sender's transaction carries the same call, and the escrow executes it: the message's event, by that one.
    const theirs = await sendAs(other(), escrow, own.input);
    expect(fold(chain.sent.filter((t) => t.to === escrow && t.hash !== own.hash).map((t) => t.input))).toEqual({ collected: true, capturable: 600000n, refundable: 400000n });
    // The node shows the own one in its block and answers no receipt for it.
    let receipts = 0;
    rewrite = (method, params, result) => {
      if (method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== own.hash) return result;
      receipts++;
      return null;
    };
    const again = await h.s.settle(m.payload, m.requirements);
    expect(receipts).toBeGreaterThanOrEqual(1);
    // The message executed once, by the other sender's transaction: never answered by the own one, which reverted.
    expect(again, JSON.stringify(again)).toMatchObject({ success: true, transaction: theirs });
    expect(calls()).toEqual([...h.before, "capture", "capture"]);
  }, 60_000);

  it("signs a capture the node dropped for a fee cap below the base fee again at the same nonce with a higher fee, where the node holds nothing at that nonce and refuses the same bytes for their price", async () => {
    const h = await held("capture");
    // The capture is signed with a fee cap of 1 wei and taken by the node, which then drops it: the base fee is above it.
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    chain.evicted = new Set();
    onSent = async () => {
      chain.evicted!.add(chain.sent.at(-1)!.hash);
      // It executed nothing: the escrow's amounts are as before it.
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.pop()!;
    shown = undefined;
    expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    // From now on the endpoint refuses a transaction whose fee cap is below the base fee, as a node does.
    const refused: Hex[] = [];
    refuseSend = (raw) => {
      if ((parseTransaction(raw).maxFeePerGas ?? 0n) >= (chain.baseFee ?? 1_000_000_000n)) return undefined;
      refused.push(keccak256(raw));
      return "max fee per gas less than block base fee";
    };
    const m = h.settled.at(-1)!;
    const answers: { success: boolean; errorReason?: string; transaction: string }[] = [];
    for (let i = 0; i < 2 && answers.at(-1)?.success !== true; i++) answers.push(await h.s.settle(m.payload, m.requirements));
    const last = chain.sent.at(-1)!;
    // One capture, by a transaction at the dropped one's nonce whose fee cap the node takes.
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true, transaction: last.hash });
    expect(last.hash).not.toBe(low.hash);
    expect(last.nonce).toBe(low.nonce);
    expect(last.maxFeePerGas).toBeGreaterThanOrEqual(2n * 1_000_000_000n);
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(refused).toEqual([]);
  }, 60_000);

  it("signs and sends nothing at a dropped capture's nonce where another transaction of the key is mined there and only the node's pending count has not caught up with its latest", async () => {
    const h = await held("capture");
    const own = gasKey(relay!.url, GAS_KEY);
    // The capture is signed with a fee cap of 1 wei and taken by the node, which then drops it.
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    chain.evicted = new Set();
    onSent = async () => {
      chain.evicted!.add(chain.sent.at(-1)!.hash);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const low = chain.sent.pop()!;
    shown = undefined;
    onSent = undefined;
    expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    // Another transaction of the gas key, at the capture's nonce, is mined: the nonce is taken at the latest block.
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x", nonce: Number(low.nonce), maxFeePerGas: 2n * 1_000_000_000n, maxPriorityFeePerGas: 1n }) });
    // Its block is above the finalized one: no finalized block shows the nonce taken.
    chain.finalized = 1000n + BigInt(chain.sent.length) - 1n;
    // The endpoint's `pending` count lags its `latest` count by that one transaction, as one was measured to for a moment
    // after a block.
    let lagged = 0;
    rewrite = (method, params, result) => {
      if (method !== "eth_getTransactionCount" || params[1] !== "pending") return result;
      lagged++;
      return `0x${(BigInt(result as string) - 1n).toString(16)}`;
    };
    const sends: Hex[] = [];
    refuseSend = (raw) => {
      sends.push(keccak256(raw));
      return undefined;
    };
    const m = h.settled.at(-1)!;
    const sent = chain.sent.length;
    const again = await h.s.settle(m.payload, m.requirements);
    rewrite = refuseSend = undefined;
    expect(lagged).toBeGreaterThanOrEqual(1);
    // Nothing signed at the taken nonce is sent: one transaction at a nonce lands, and this one already has.
    expect(sends, JSON.stringify(again)).toEqual([]);
    expect(chain.sent).toHaveLength(sent);
    expect(again.success, JSON.stringify(again)).toBe(false);
  }, 60_000);

  it("signs nothing more for an underpriced capture the endpoint's lookup by hash does not find while the node holds it: its pending count shows a transaction at the nonce", async () => {
    const h = await held("capture");
    feesNext = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n };
    // The node takes the send and holds it unmined; the endpoint's lookups by hash come from a node that does not hold it.
    chain.withhold = true;
    chain.unindexed = true;
    shown = chain.sent.length;
    const first = await h.send();
    const low = chain.sent.at(-1)!;
    expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    const m = h.settled.at(-1)!;
    const sent = chain.sent.length;
    const again = await h.s.settle(m.payload, m.requirements);
    expect(again, JSON.stringify(again)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
    expect(chain.sent).toHaveLength(sent);
    expect((await h.s.claims()).flatMap((c) => c.sent).filter((t) => t !== low.hash && !chain.sent.some((x) => x.hash === t))).toEqual([]);
  }, 60_000);

  for (const suggested of [2_000_000_000n, 10n ** 12n]) {
    it(`signs ${suggested > 10n ** 10n ? "no replacement whose own fee bound is above the network's whole fee budget, whatever tip the node suggests" : "a replacement whose fee bound is within the network's fee budget (control)"}`, async () => {
      const budget = 10n ** 16n;
      budgetNext = budget;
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
      // The tip the node suggests: 2 gwei, or 1,000 gwei.
      chain.tip = suggested;
      const again = await h.s.settle(m.payload, m.requirements);
      const last = chain.sent.at(-1)!;
      const bound = last.gas * last.maxFeePerGas;
      expect(bound <= budget, `the last transaction sent (${last.hash === low.hash ? "the first" : "a replacement"}) may pay ${bound} wei of a budget of ${budget}`).toBe(true);
      if (suggested > 10n ** 10n) {
        // Nothing is signed: the held one stays the row's, and the answer names it.
        expect(last.hash).toBe(low.hash);
        expect(again).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
      } else {
        expect(last.hash).not.toBe(low.hash);
        expect(last.nonce).toBe(low.nonce);
      }
    }, 60_000);
  }

  it("sends nothing where the key signs a replacement at another nonce than the one asked", async () => {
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
    // The key ignores the nonce it is asked to sign at, and signs at its next one, with the fees asked.
    nonceIgnored = true;
    const sent = chain.sent.length;
    const again = await h.s.settle(m.payload, m.requirements);
    // A second capture at another nonce could execute beside the first: nothing is sent.
    expect(chain.sent).toHaveLength(sent);
    expect(again, JSON.stringify(again)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
  }, 60_000);

  it("sends nothing where the key signs a replacement from another account than the one that signed what it replaces", async () => {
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
    // The replacement is signed at the nonce and fees asked, by another account: its nonce there is no bar to the first.
    otherAccount = true;
    const sent = chain.sent.length;
    const again = await h.s.settle(m.payload, m.requirements);
    expect(chain.sent).toHaveLength(sent);
    expect(again, JSON.stringify(again)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: low.hash });
  }, 60_000);

  it("answers a capture success by the transaction a replacement was made of, where that one executed, the node shows no receipt of it, and the row names the replacement, which the node dropped", async () => {
    const h = await held("capture");
    // The capture is held underpriced; a repeat replaces it at its nonce, and the row names the replacement.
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
    onSent = async () => {
      chain.pooled!.add(chain.sent.at(-1)!.hash);
      chain.unmined = 2;
      shown = chain.sent.length - 2;
    };
    const replacedBy = await h.s.settle(m.payload, m.requirements);
    const replacement = chain.sent.at(-1)!;
    expect(replacement.hash).not.toBe(low.hash);
    expect(replacement.nonce).toBe(low.nonce);
    expect(replacedBy).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: replacement.hash });
    // The first one is mined after all and executes; the node drops the replacement, and answers no receipt of the first.
    chain.sent.pop();
    chain.evicted = new Set([replacement.hash]);
    chain.pooled = new Set();
    chain.unmined = undefined;
    shown = undefined;
    let receipts = 0;
    rewrite = (method, params, result) => {
      if (method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== low.hash) return result;
      receipts++;
      return null;
    };
    const again = await h.s.settle(m.payload, m.requirements);
    expect(receipts).toBeGreaterThanOrEqual(1);
    expect(again, JSON.stringify(again)).toMatchObject({ success: true, transaction: low.hash });
    expect(calls()).toEqual([...h.before, "capture"]);
  }, 60_000);

  it("sends nothing for a message whose row names a transaction the module keeps no signed bytes of", async () => {
    const h = await held("capture");
    // The capture lands and the answer to its send is lost; the endpoint's reads stay a block behind it, its lookups
    // by hash find nothing and its finalized block is the one before the capture's, so the repeat's read shows the
    // message still to land.
    chain.finalized = 1000n + BigInt(chain.sent.length);
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed.hash });
    const m = h.settled.at(-1)!;
    // The module's kept bytes of it are lost (a state write that did not last).
    const admin = new pg.Pool({ connectionString: process.env["INTEGRA_DATABASE_URL"]!, max: 1 });
    let deleted = 0;
    try {
      const names = (await admin.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname LIKE 'facilitator_%'")).rows.map((r) => r.datname);
      for (const name of names) {
        const url = new URL(process.env["INTEGRA_DATABASE_URL"]!);
        url.pathname = `/${name}`;
        const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
        pool.on("error", () => {});
        try {
          deleted += (await pool.query("DELETE FROM module_state WHERE key = $1", [`signed:${landed.hash}`])).rowCount ?? 0;
        } catch {
          // Another test's database, dropped meanwhile, or one without the table.
        } finally {
          await pool.end().catch(() => {});
        }
      }
    } finally {
      await admin.end();
    }
    expect(deleted).toBe(1);
    const sent = chain.sent.length;
    const again = await h.s.settle(m.payload, m.requirements);
    // Nothing is signed at a new nonce past a transaction that may have landed: one capture only.
    expect(chain.sent).toHaveLength(sent);
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(again.success, JSON.stringify(again)).toBe(false);
  }, 60_000);

  it("signs a capture at a new nonce on the key's count at the finalized block read by that block's hash, where the endpoint answers the count by that block's number from a node behind", async () => {
    const h = await held("capture");
    const own = gasKey(relay!.url, GAS_KEY);
    // The capture is signed and named; its send never reaches the node. Another transaction of the gas key takes its nonce.
    sendFault = "throws";
    expect(await h.send()).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    // That transaction's block is finalized, three blocks below the head.
    const finalized = 1000n + BigInt(chain.sent.length);
    chain.finalized = finalized;
    chain.deeper = 3n;
    // A count asked by the finalized block's number is answered from a node behind that transaction; asked by the
    // block's hash, it is the block's own.
    let byNumber = 0;
    rewrite = (method, params, result) => {
      if (method !== "eth_getTransactionCount" || typeof params[1] !== "string" || !params[1].startsWith("0x") || BigInt(params[1]) !== finalized) return result;
      byNumber++;
      return `0x${(BigInt(result as string) - 1n).toString(16)}`;
    };
    const m = h.settled.at(-1)!;
    const paid = await h.s.settle(m.payload, m.requirements);
    rewrite = undefined;
    expect(paid, JSON.stringify(paid)).toMatchObject({ success: true });
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(byNumber).toBe(0);
  }, 60_000);
});
