// The later messages of the EVM multi-step schemes, as x402's own resource-server code sends them, through the
// settler's /verify and /settle over HTTP: batch settlement's claim and settle (x402's channel manager). Every message
// is built and signed by the stock @x402/evm 2.31.0 client, server scheme and manager; the settler is the resource
// server's only facilitator. Beside each accepted message, its refused twin.
//
// Chain: the stub of evm-node.ts, which runs no EVM. The channel contract's `channels` and `receivers` are folded from
// the transactions the stub received, so the class's reads of the state move as the contract's would. No contract rule
// is checked here: the stub shows what the settler sent, not that it would execute.
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { BATCH_SETTLEMENT_ADDRESS, ERC3009_DEPOSIT_COLLECTOR_ADDRESS } from "@x402/evm";
import { batchSettlementABI } from "@x402/evm/batch-settlement";
import { BatchSettlementEvmScheme as BatchClient, computeChannelId } from "@x402/evm/batch-settlement/client";
import { BatchSettlementEvmScheme as BatchServer } from "@x402/evm/batch-settlement/server";
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { AUTHORIZATION_USED_TOPIC, chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

const NETWORK = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const key = (label: string): Hex => keccak256(toHex(`evm-later:${label}`));
const GAS_KEY = key("gas");
const payer = privateKeyToAccount(key("payer"));
const authorizer = privateKeyToAccount(key("receiver-authorizer"));
const payTo = privateKeyToAccount(key("pay-to")).address;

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

  async function channelSettler(): Promise<Settler> {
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
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: gasKey(node.url, GAS_KEY), schemes: ["batch-settlement"] }] });
    return settler;
  }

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
        // Every third lookup of its receipt (the one for its logs, after the two proofs of its block) answers another block.
        let n = 0;
        chain.hook = async (method, params) => {
          if (method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== mined) return;
          n += 1;
          chain.receiptMore = n % 3 === 0 ? { blockHash: `0x${"66".repeat(32)}` as Hex } : undefined;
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

  it("answers a refund the chain mined and reverted final once its block is finalized, naming it, and sends nothing for a repeat", async () => {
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
    // 3,000 blocks below the finalized one, on a node without EIP-2935: final within a few repeats, each walking on.
    chain.deeper = 3_000n;
    let final = await s.settle(refund.payload, refund.requirements);
    for (let i = 0; i < 3 && final.errorReason === "settlement_pending"; i++) final = await s.settle(refund.payload, refund.requirements);
    expect(final).toMatchObject({ success: false, transaction: reverted });
    expect(final.errorReason).not.toBe("settlement_pending");
    expect(await s.settle(refund.payload, refund.requirements)).toMatchObject({ success: false, errorReason: final.errorReason, transaction: reverted });
    expect(calls()).toEqual(["deposit", "multicall"]);
  });
});
