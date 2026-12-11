// The `evm` module's `exact` scheme on x402's `ExactEvmScheme` of @x402/evm 2.31.0, through the settler's /verify and
// /settle over HTTP: lcp's vectors for x402/exact/eip155/eip3009 and x402/exact/eip155/permit2 against a node stub
// (test/evm-node.ts), each expected answer stated by the vector (its payer, its signed members, its agreement value) or
// by the profile (the logs a landed authorization leaves, the record's key); the vectors' refusals and the options
// `exact` refuses on EVM; one payer's agreement and payment under one H as two rows; lcp's read and the fee the budget
// counts for a transaction whose receipt the node withholds; a stock client's payment another account landed before it
// is presented, answered as x402's class answers it; and what /supported states of the evm and erc7710 kinds.
import { exactEip3009, type PaymentPayload as LcpPayload } from "@integraledger/lcp/x402";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { concat, createPublicClient, decodeFunctionData, encodeAbiParameters, http, keccak256, parseSignature, serializeErc6492Signature, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { eip3009ABI, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { ExactEvmScheme as ExactEvmClient } from "@x402/evm/exact/client";
import { x402Client } from "@x402/core/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettlerConfig } from "../src/core.js";
import type { EvmConfig } from "../src/modules/evm/index.js";
import { AUTHORIZATION_USED_TOPIC, chainOf, evmNode, profileLogs, type EvmChain } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import { until, type Stub } from "./support.js";

const E3009 = lcpVector("x402-exact-eip155-eip3009");
const P2 = lcpVector("x402-exact-eip155-permit2");
const GATEWAY = lcpVector("x402-exact-eip155-gateway-batched");
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";

interface Fixed {
  H: Hex;
  payer: Hex;
  payerKey: Hex;
  now: number;
  link: string;
}
const FIXED = pointer<Fixed>(E3009, "/fixed");
/** The vectors' signed payments: each file's B6 row presents the payment the file signs. */
const PAYMENT_3009 = pointer<PaymentPayload>(E3009, "/buyer/rows/1/input/presented");
const PAYMENT_P2 = pointer<PaymentPayload>(P2, "/buyer/rows/1/input/presented");
const TOKEN = PAYMENT_3009.accepted.asset;
/** The reasons x402 gives a request the settler refuses before the class: the core's and the profile's. */
const REFUSED = ["invalid_payment_requirements", "invalid_payload", "invalid_network", "unsupported_scheme"];

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  // x402's class reads the signed window against Date.now(); the vectors sign at `now`. Only Date is moved.
  vi.useFakeTimers({ toFake: ["Date"], now: FIXED.now * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** The settler with the evm module's `exact` on the vectors' network, its gas key generated here. */
async function exactOn(more: Partial<SettlerConfig> = {}): Promise<{ settler: Settler; key: Hex }> {
  chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, PERMIT2]);
  node = await evmNode(chain);
  const signer = gasKey(node.url);
  settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }] }, more);
  return { settler, key: signer.address };
}

/** The record's key of a single-use value, as the settler's record writes it. */
function singleUse(signer: string, scope: string, value: string): string {
  return JSON.stringify(["single-use", signer.toLowerCase(), scope.toLowerCase(), value, null]);
}

describe("x402/exact/eip155/eip3009 through the evm module", () => {
  it("verifies V2's payment as its payer's, settles it by sending the authorization the payer signed, every member unchanged, and records it by network, token, payer and nonce until validBefore", async () => {
    const { settler, key } = await exactOn();
    expect(await settler.verify(PAYMENT_3009)).toMatchObject({ isValid: true, payer: FIXED.payer });
    expect(chain.sent).toHaveLength(0);

    const settled = await settler.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(1);
    const tx = chain.sent[0]!;
    expect(settled).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: FIXED.payer });
    // The transaction is the module's key's, to the token, carrying the vector's authorization and signature.
    expect(tx.from).toBe(key.toLowerCase());
    expect(tx.to).toBe(TOKEN.toLowerCase());
    const call = decodeFunctionData({ abi: eip3009ABI, data: tx.input });
    const a = (PAYMENT_3009.payload as { authorization: Record<string, string> }).authorization;
    const sig = parseSignature((PAYMENT_3009.payload as { signature: Hex }).signature);
    expect(call.functionName).toBe("transferWithAuthorization");
    expect(call.args.map((v) => (typeof v === "string" ? v.toLowerCase() : v))).toEqual([
      a["from"]!.toLowerCase(),
      a["to"]!.toLowerCase(),
      BigInt(a["value"]!),
      BigInt(a["validAfter"]!),
      BigInt(a["validBefore"]!),
      a["nonce"]!.toLowerCase(),
      Number(sig.v),
      sig.r,
      sig.s,
    ]);
    expect(await settler.rows()).toEqual([
      {
        network: NETWORK,
        key: singleUse(FIXED.payer, TOKEN, FIXED.H),
        pairing: "x402/exact/eip155/eip3009",
        final: true,
        transaction: tx.hash,
        keep_until: String(BigInt(a["validBefore"]!) * 1000n),
      },
    ]);
  });

  it("keys one payer's agreement and payment under one H as two instruments: two submissions, two rows", async () => {
    const { settler } = await exactOn();
    // The agreement: V1's authorization with the vector's agreement value as its nonce, signed by the vector's payer.
    const ag = pointer<{ expectValue: Hex }>(E3009, "/AG");
    const required = { x402Version: 2 as const, resource: PAYMENT_3009.resource!, accepts: [PAYMENT_3009.accepted] };
    const unsigned = await exactEip3009.build({ required, accepted: PAYMENT_3009.accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H, "agreement");
    if ("refused" in unsigned) throw new Error(String(unsigned.code));
    const signature = await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never);
    const agreement = unsigned.complete(signature) as LcpPayload as unknown as PaymentPayload;

    expect(await settler.settle(agreement)).toMatchObject({ success: true, payer: FIXED.payer });
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: true, payer: FIXED.payer });
    expect(chain.sent).toHaveLength(2);
    expect((await settler.rows()).map((r) => [r.key, r.final, r.transaction])).toEqual([
      [singleUse(FIXED.payer, TOKEN, ag.expectValue), true, chain.sent[0]!.hash],
      [singleUse(FIXED.payer, TOKEN, FIXED.H), true, chain.sent[1]!.hash],
    ]);
  });

  it("refuses each of the vector's options the pairing does not offer, records nothing and sends nothing", async () => {
    const { settler } = await exactOn();
    const rows = pointer<{ case: string; accepted: PaymentRequirements; payment: string }[]>(E3009, "/boundAccepted/rows");
    expect(rows).not.toHaveLength(0);
    for (const row of rows) {
      const payload = { ...pointer<PaymentPayload>(E3009, row.payment), accepted: row.accepted };
      const v = await settler.verify(payload);
      expect(v.isValid, row.case).toBe(false);
      expect(REFUSED, row.case).toContain(v.invalidReason);
      expect(await settler.settle(payload), row.case).toMatchObject({ success: false, transaction: "" });
    }
    expect(await settler.rows()).toEqual([]);
    expect(chain.methods).toEqual([]);
  });

  it("refuses, before the class is asked, an option with splits, Circle's batched option, a verifyingContract that is not the asset, and one that names a settlement on Tempo", async () => {
    const { settler } = await exactOn();
    const o = PAYMENT_3009.accepted;
    const gateway = pointer<PaymentPayload>(GATEWAY, "/buyer/rows/1/input/presented");
    const cases: [string, PaymentPayload][] = [
      ["splits", { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, splits: [{ payTo: o.payTo, bps: 10000 }] } } }],
      ["GatewayWalletBatched", { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, name: "GatewayWalletBatched" } } }],
      ["verifyingContract", { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, verifyingContract: o.payTo } } }],
      // Tempo's facilitator's option with the payout address alone, as its guide's `evm.charge` writes it, and with the
      // binding: lcp's EIP-3009 pairing takes the first, and the settler would send the payment to Tempo's deposit address.
      ["tempoSettlement", { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, tempoSettlement: o.payTo } } }],
      ["tempoSettlementBinding", { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, tempoSettlement: o.payTo, tempoSettlementBinding: "nonce-v1" } } }],
      ["the gateway-batched vector's payment", gateway],
    ];
    for (const [name, payload] of cases) {
      expect(await settler.verify(payload), name).toEqual({ isValid: false, invalidReason: "invalid_payment_requirements" });
      expect(await settler.settle(payload), name).toMatchObject({ success: false, errorReason: "invalid_payment_requirements", transaction: "" });
    }
    expect(await settler.rows()).toEqual([]);
    expect(chain.methods).toEqual([]);
    // An empty splits list pays one payee, and is the class's to settle.
    const empty = { ...PAYMENT_3009, accepted: { ...o, extra: { ...o.extra, splits: [] } } };
    expect(await settler.verify(empty)).toMatchObject({ isValid: true, payer: FIXED.payer });
  });

  it("answers a settle whose receipt the node withholds pending at its bound's fee, sends it once, and once the chain shows it answers success by lcp's read with the fee the receipt shows", async () => {
    const { settler, key } = await exactOn({ feeBudgets: [{ network: NETWORK, amount: 10n ** 18n, periodSeconds: 3600 }] });
    chain.withhold = true;
    const pending = await settler.settle(PAYMENT_3009);
    const tx = chain.sent[0]!;
    expect(pending).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: tx.hash, network: NETWORK });
    // Before inclusion the budget counts the transaction's own bound: its gas limit times its fee cap.
    expect(await settler.fees()).toEqual([{ transaction: tx.hash, fee: String(tx.gas * tx.maxFeePerGas), included: false }]);
    // x402's class keeps what it sent in the settler's database, the module the account and nonce it was signed at
    // (what a finalized block's proof that another transaction took that nonce reads), its call (the contract and the
    // call data, as one digest) and the node's head as it was signed, and a repeat while the receipt is withheld sends
    // nothing.
    const signature = (PAYMENT_3009.payload as { signature: string }).signature;
    expect(await settler.state()).toEqual([
      { module: "evm", key: `pending-settlement:${signature}`, value: tx.hash },
      { module: "evm", key: `sent-at:${tx.hash}`, value: { from: key.toLowerCase(), nonce: "0", call: keccak256(concat([tx.to, tx.input])), since: "1000" } },
    ]);
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: tx.hash });
    expect(chain.sent).toHaveLength(1);
    // Included: lcp's read, given the transaction the record holds, finds the authorization's use and its transfer.
    chain.withhold = false;
    expect(await settler.settle(PAYMENT_3009)).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: FIXED.payer });
    expect(chain.sent).toHaveLength(1);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, tx.hash]]);
    await until(async () => (await settler.fees())[0]?.included === true);
    expect(await settler.fees()).toEqual([{ transaction: tx.hash, fee: String(65_000n * 1_500_000_000n), included: true }]);
  });

  it("answers a copy re-signed under a claim's nonce, which landed by another route, invalid_transaction_state and leaves the row the claim's: the settler never gave that body to the class", async () => {
    const { settler } = await exactOn();
    // The claim: V2's payment, given to x402's class, whose send the node refuses, taking nothing.
    chain.refuse = 1;
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, transaction: "" });
    expect(chain.sent).toHaveLength(0);
    expect((await settler.rows()).map((r) => r.final)).toEqual([false]);
    // The copy: the payer signs, with lcp's build, the same H as the nonce at a value of 1, and another account sends it
    // to the token, so the chain shows the claim's nonce used by a transfer of 1.
    const accepted = { ...PAYMENT_3009.accepted, amount: "1" };
    const required = { x402Version: 2 as const, resource: PAYMENT_3009.resource!, accepts: [accepted] };
    const unsigned = await exactEip3009.build({ required, accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H);
    if ("refused" in unsigned) throw new Error(String(unsigned.code));
    const copy = unsigned.complete(await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never)) as LcpPayload as unknown as PaymentPayload;
    const a = (copy.payload as { authorization: Record<string, string> }).authorization;
    expect([a["nonce"], a["value"]]).toEqual([FIXED.H, "1"]);
    const sig = parseSignature((copy.payload as { signature: Hex }).signature);
    await gasKey(node!.url).writeContract({
      address: TOKEN as Hex,
      abi: eip3009ABI,
      functionName: "transferWithAuthorization",
      args: [a["from"], a["to"], BigInt(a["value"]!), BigInt(a["validAfter"]!), BigInt(a["validBefore"]!), a["nonce"], Number(sig.v), sig.r, sig.s],
    });
    const landed = chain.sent[0]!.hash;
    // lcp's read shows the copy as the payment presented; the row's body is V2's, so the copy is not this settler's.
    expect(await settler.settle(copy)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: landed, network: NETWORK });
    expect((await settler.rows()).map((r) => r.final)).toEqual([false]);
    expect(chain.sent).toHaveLength(1);
    // The claim's own body is not what landed: lcp's read shows another payment, and the row is made final on that.
    expect(await settler.settle(PAYMENT_3009)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: landed, network: NETWORK });
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, landed]]);
    expect(chain.sent).toHaveLength(1);
  });

  it("answers a copy re-signed under a claim's nonce invalid_transaction_state where the claim's own payment landed by another route, and leaves the row the claim's: that payment's own repeat is then its success", async () => {
    const { settler } = await exactOn();
    chain.refuse = 1;
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, transaction: "" });
    // V2's authorization, sent to the token by another account: the payment the claim gave to the class lands.
    const a = (PAYMENT_3009.payload as { authorization: Record<string, string> }).authorization;
    const sig = parseSignature((PAYMENT_3009.payload as { signature: Hex }).signature);
    await gasKey(node!.url).writeContract({
      address: TOKEN as Hex,
      abi: eip3009ABI,
      functionName: "transferWithAuthorization",
      args: [a["from"], a["to"], BigInt(a["value"]!), BigInt(a["validAfter"]!), BigInt(a["validBefore"]!), a["nonce"], Number(sig.v), sig.r, sig.s],
    });
    const landed = chain.sent[0]!.hash;
    // A copy under the same H at a value of 1, which lcp's read shows is not what landed.
    const accepted = { ...PAYMENT_3009.accepted, amount: "1" };
    const required = { x402Version: 2 as const, resource: PAYMENT_3009.resource!, accepts: [accepted] };
    const unsigned = await exactEip3009.build({ required, accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H);
    if ("refused" in unsigned) throw new Error(String(unsigned.code));
    const copy = unsigned.complete(await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never)) as LcpPayload as unknown as PaymentPayload;
    expect(await settler.settle(copy)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: landed, network: NETWORK });
    expect((await settler.rows()).map((r) => r.final)).toEqual([false]);
    // The claim's own body: given to the class, and what landed.
    expect(await settler.settle(PAYMENT_3009)).toEqual({ success: true, transaction: landed, network: NETWORK, payer: FIXED.payer });
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, landed]]);
    expect(chain.sent).toHaveLength(1);
  });

  it("counts on an OP Stack network the L1 data fee its key pays beside the L2 fee: the GasPriceOracle's getL1Fee in the bound, the receipt's l1Fee once included", async () => {
    const { settler } = await exactOn({ feeBudgets: [{ network: NETWORK, amount: 10n ** 18n, periodSeconds: 3600 }] });
    // As an OP Stack node answers: the GasPriceOracle predeploy's getL1Fee(bytes), and a receipt's L1 members.
    const [estimate, paid] = [41_000_000_000n, 39_500_000_000n];
    chain.answers = (to, input) =>
      to === "0x420000000000000000000000000000000000000f" && input.startsWith("0x49948e0e") ? encodeAbiParameters([{ type: "uint256" }], [estimate]) : undefined;
    chain.receiptMore = { l1Fee: `0x${paid.toString(16)}`, l1GasUsed: "0x640", l1GasPrice: "0x3b9aca00", l1BaseFeeScalar: "0x8dd", l1BlobBaseFee: "0x1", l1BlobBaseFeeScalar: "0x101c12" };
    chain.withhold = true;
    await settler.settle(PAYMENT_3009);
    const tx = chain.sent[0]!;
    expect(await settler.fees()).toEqual([{ transaction: tx.hash, fee: String(tx.gas * tx.maxFeePerGas + estimate), included: false }]);
    chain.withhold = false;
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: true, transaction: tx.hash });
    await until(async () => (await settler.fees())[0]?.included === true);
    expect(await settler.fees()).toEqual([{ transaction: tx.hash, fee: String(65_000n * 1_500_000_000n + paid), included: true }]);
  });

  it("counts in the fee budget the transaction that deploys the payer's wallet before its payment, which no answer names", async () => {
    // ERC-6492: V1's signature wrapped with the factory call that deploys the payer's wallet, which has no code yet.
    const factory: Hex = "0x0000000000000000000000000000000000006492";
    chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, PERMIT2]);
    chain.logsOf = (to, input) => (to === factory ? [] : profileLogs(to, input));
    node = await evmNode(chain);
    const evm: EvmConfig[] = [{ network: NETWORK, rpc: node.url, signer: gasKey(node.url), schemes: ["exact"], eip6492AllowedFactories: [factory] }];
    settler = await settlerOf({ evm }, { feeBudgets: [{ network: NETWORK, amount: 10n ** 18n, periodSeconds: 3600 }] });
    const inner = (PAYMENT_3009.payload as { signature: Hex }).signature;
    const signature = serializeErc6492Signature({ address: factory, data: "0xdeadbeef", signature: inner });
    const answer = await settler.settle({ ...PAYMENT_3009, payload: { ...PAYMENT_3009.payload, signature } });
    const [deploy, transfer] = chain.sent;
    expect([deploy?.to, answer]).toEqual([factory, { success: true, transaction: transfer?.hash, network: NETWORK, payer: FIXED.payer }]);
    // The core counts the transaction the answer names; the deploy is counted as the gas key sends it.
    const counted = async () => (await settler!.fees()).filter((f) => f.included).length;
    const by = performance.now() + 2_000;
    await until(async () => (await counted()) === 2 || performance.now() > by);
    const paid = String(65_000n * 1_500_000_000n);
    expect((await settler.fees()).sort((a, b) => a.transaction.localeCompare(b.transaction))).toEqual(
      [deploy!.hash, transfer!.hash].sort().map((transaction) => ({ transaction, fee: paid, included: true })),
    );
  });
});

/**
 * USDC's `transferWithAuthorization` (FiatToken v2.2) as the node answers a call of it: it reverts for an authorizer and
 * nonce the token has already used, with the reason Base Sepolia's USDC gives ("FiatTokenV2: authorization is used or
 * canceled"), which is how x402's class finds the nonce used.
 */
function usedAuthorizationsRevert(c: EvmChain): void {
  const use = (to: string, input: Hex) => profileLogs(to as Hex, input)?.find((l) => l.topics[0] === AUTHORIZATION_USED_TOPIC);
  c.reverts = (to, input) => {
    const mine = use(to, input);
    const used = mine !== undefined && c.sent.some((s) => { const u = use(s.to, s.input); return u?.address === mine.address && u.topics[1] === mine.topics[1] && u.topics[2] === mine.topics[2]; });
    return used ? "FiatTokenV2: authorization is used or canceled" : undefined;
  };
}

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

/** The payer's payment for V2's option as x402's stock client (`@x402/evm` 2.31.0) makes it, its nonce drawn at random. */
async function stockPaid(): Promise<PaymentPayload> {
  const required = exactEip3009.advertise({ x402Version: 2, resource: PAYMENT_3009.resource!, accepts: [PAYMENT_3009.accepted] } as never, FIXED.H, FIXED.link, PAYMENT_3009.accepted as never);
  if ("refused" in required) throw new Error(String(required.code));
  const client = new x402Client().register(NETWORK, new ExactEvmClient(privateKeyToAccount(FIXED.payerKey)));
  return (await client.createPaymentPayload(required as never)) as PaymentPayload;
}

describe("x402/exact/eip155/eip3009 landed by another account before it is presented", () => {
  it("answers /verify of a payment of x402's stock client as x402's class answers it on the same node: valid before it lands, a used authorization once another account landed it; /settle refuses it and sends nothing", async () => {
    const { settler } = await exactOn();
    usedAuthorizationsRevert(chain);
    const paid = await stockPaid();
    const facilitator = new ExactEvmScheme(gasKey(node!.url));
    expect(await facilitator.verify(paid, paid.accepted)).toMatchObject({ isValid: true });
    expect(await settler.verify(paid)).toEqual({ isValid: true, payer: FIXED.payer });
    const landed = await landedByAnother(paid);
    const stock = await facilitator.verify(paid, paid.accepted);
    expect(stock).toMatchObject({ isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used", payer: FIXED.payer });
    const used = { isValid: false, invalidReason: stock.invalidReason, payer: FIXED.payer };
    expect(await settler.verify(paid)).toMatchObject(used);
    expect(await settler.settle(paid)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: landed, network: NETWORK });
    // /settle made the row final, which /verify then refuses by its record, as it refuses every payment the record holds.
    expect(await settler.verify(paid)).toEqual({ isValid: false, invalidReason: "invalid_transaction_state", payer: FIXED.payer });
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
  });
});

describe("x402/exact/eip155/permit2 through the evm module", () => {
  it("verifies EV1's permit as its owner's, settles it through x402's exact Permit2 proxy with the permit unchanged, and records it by owner and nonce until the deadline", async () => {
    const { settler } = await exactOn();
    const owner = pointer<Hex>(P2, "/fixed/payer");
    expect(await settler.verify(PAYMENT_P2)).toMatchObject({ isValid: true, payer: owner });
    const settled = await settler.settle(PAYMENT_P2);
    const tx = chain.sent.at(-1)!;
    expect(settled).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: owner });
    expect(tx.to).toBe(x402ExactPermit2ProxyAddress.toLowerCase());
    expect(tx.input.toLowerCase()).toContain((PAYMENT_P2.payload as { signature: Hex }).signature.slice(2).toLowerCase());
    expect(await settler.rows()).toEqual([
      {
        network: NETWORK,
        key: singleUse(owner, PERMIT2, pointer<string>(P2, "/EV1/expectNonceDecimal")),
        pairing: "x402/exact/eip155/permit2",
        // Live, naming its transaction: a success on a receipt at the head is final only once a read shows it final, and
        // the stub's Permit2 read, which reads the nonce's bitmap at no block but the head, shows no search whole.
        final: false,
        transaction: tx.hash,
        // Its keep, by which the sweep drops it should no repeat ever make it final.
        keep_until: String(BigInt(pointer<string>(P2, "/EV1/expectDeadline")) * 1000n),
      },
    ]);
  });

  it("refuses each of the permit2 vector's options the pairing does not offer", async () => {
    const { settler } = await exactOn();
    for (const row of pointer<{ case: string; accepted: PaymentRequirements; payment: string }[]>(P2, "/boundAccepted/rows")) {
      const payload = { ...pointer<PaymentPayload>(P2, row.payment), accepted: row.accepted };
      const v = await settler.verify(payload);
      expect(v.isValid, row.case).toBe(false);
      expect(REFUSED, row.case).toContain(v.invalidReason);
    }
    expect(await settler.rows()).toEqual([]);
    expect(chain.sent).toHaveLength(0);
  });
});

describe("x402/exact/eip155/eip3009 at zero, as Base Sepolia's USDC takes it", () => {
  // A payment of amount 0 and its transferWithAuthorization's logs, as Base Sepolia's node simulated it (the fixture names it).
  const Z = JSON.parse(readFileSync(new URL("./fixtures/base-sepolia-eip3009-zero.json", import.meta.url), "utf8")) as {
    block: { timestamp: number };
    payment: PaymentPayload;
    simulation: { logs: unknown[] };
  };

  it("verifies and settles the payment of 0, sending its authorization, which leaves the logs the chain's simulation shows", async () => {
    vi.setSystemTime(Z.block.timestamp * 1000);
    const { settler } = await exactOn();
    const payer = (Z.payment.payload as { authorization: { from: string } }).authorization.from;
    expect(await settler.verify(Z.payment)).toMatchObject({ isValid: true, payer });
    const settled = await settler.settle(Z.payment);
    expect(settled).toMatchObject({ success: true, network: NETWORK, payer });
    const tx = chain.sent.at(-1)!;
    expect(settled.transaction).toBe(tx.hash);
    expect(profileLogs(tx.to, tx.input)).toEqual(Z.simulation.logs);
  });
});

describe("what /supported states of the evm and erc7710 modules", () => {
  it("states each configured scheme on each network once, with the gas key as relayer and as its signer, its pairings, and the one that takes zero; erc7710's behind exact", async () => {
    chain = chainOf(FIXED.now, [TOKEN]);
    node = await evmNode(chain);
    const signer = gasKey(node.url);
    settler = await settlerOf({
      evm: [
        { network: NETWORK, rpc: node.url, signer },
        { network: "eip155:8453", rpc: node.url, signer, schemes: ["exact", "upto"] },
      ],
      erc7710: [{ network: NETWORK, rpc: node.url, signer }],
    });
    const supported = await settler.supported();
    const exact = ["x402/exact/eip155/eip3009", "x402/exact/eip155/permit2"];
    const erc7710 = ["x402/exact/eip155/erc7710", "x402/exact/eip155/erc7710-salt"];
    const zero = ["x402/exact/eip155/eip3009"];
    expect(supported.kinds.map((k) => [k.scheme, k.network, k.extra?.["pairings"], k.extra?.["acceptsZero"]])).toEqual([
      ["exact", NETWORK, [...erc7710, ...exact], zero],
      ["upto", NETWORK, ["x402/upto/eip155/permit2"], []],
      ["auth-capture", NETWORK, ["x402/auth-capture/eip155/eip3009", "x402/auth-capture/eip155/permit2"], []],
      ["batch-settlement", NETWORK, ["x402/batch-settlement/eip155"], []],
      ["exact", "eip155:8453", exact, zero],
      ["upto", "eip155:8453", ["x402/upto/eip155/permit2"], []],
    ]);
    for (const k of supported.kinds) expect(k.extra, `${k.scheme} ${k.network}`).toMatchObject({ key: "relayer" });
    expect(supported.signers).toEqual({ "eip155:*": [signer.address] });
  });
});

describe("x402/exact and x402/upto on EVM: a transaction the node dropped whose nonce another payment of the gas key took", () => {
  /** Anvil's published development account 2, the upto vector's `facilitatorAddress`; it signs only for the stub. */
  const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
  const UPTO = pointer<PaymentPayload>(lcpVector("x402-upto-eip155-permit2"), "/buyer/rows/1/input/presented");

  /**
   * The settler with `exact` and `upto`, its key's receipt wait `waitMs` long, as x402's 180 s wait outlasts a hold.
   * `sender` false: a key that does not sign without sending (x402's `FacilitatorEvmSigner` alone), of whose
   * transactions the module knows only what the node answers by their hash.
   */
  async function keyed(waitMs: number, sender = true): Promise<Settler> {
    chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, PERMIT2]);
    node = await evmNode(chain);
    const signer = gasKey(node.url, ANVIL_2);
    if (!sender) Object.assign(signer, { signTransaction: undefined, sendRawTransaction: undefined });
    const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
    Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: waitMs }) });
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact", "upto"] }] });
    return settler;
  }

  /**
   * `first` is sent and held; while its settle still waits for its receipt the node drops it (no receipt, none by its
   * hash, Permit2's bit unspent), and `second`, another payment, is signed at the freed nonce and mined. The first
   * settle's answer, its held transaction and the second's.
   */
  async function takenWhileWaiting(first: PaymentPayload, second: PaymentPayload): Promise<{ answer: Record<string, unknown>; held: Hex; input: Hex; other: Hex }> {
    chain.withhold = true;
    const pending = settler!.settle(first);
    // Until the class's wait has looked the transaction up by its hash after its first look for a receipt: viem then
    // holds it, and looks for another transaction at its nonce once its receipt is gone.
    await until(() => {
      const m = chain.methods;
      const receipt = m.indexOf("eth_getTransactionReceipt", m.indexOf("eth_sendRawTransaction"));
      return chain.sent.length === 1 && receipt >= 0 && m.lastIndexOf("eth_getTransactionByHash") > receipt;
    });
    const held = chain.sent[0]!;
    chain.evicted = new Set([held.hash]);
    chain.sent.splice(0, 1);
    chain.spent.clear();
    chain.withhold = false;
    // The head moves past the block the wait last saw, as blocks are built.
    chain.deeper = 2n;
    expect(await settler!.settle(second)).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]!.nonce).toBe(held.nonce);
    return { answer: (await pending) as Record<string, unknown>, held: held.hash, input: held.input, other: chain.sent[0]!.hash };
  }

  for (const [label, first, second] of [
    ["an exact Permit2 payment, an exact EIP-3009 payment taking its nonce", PAYMENT_P2, PAYMENT_3009],
    ["an exact EIP-3009 payment, an exact Permit2 payment taking its nonce", PAYMENT_3009, PAYMENT_P2],
    ["an upto Permit2 payment, an exact EIP-3009 payment taking its nonce", UPTO, PAYMENT_3009],
  ] as const) {
    it(`never answers success for ${label.split(",")[0]} on the other payment's receipt, and settles it on a repeat once a finalized block shows its nonce taken, by the same authorization, once`, async () => {
      const s = await keyed(10_000);
      const { answer, held, input, other } = await takenWhileWaiting(first, second);
      // Its own transaction executed nothing: pending, naming it, and its row not final.
      expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held });
      expect((await s.rows()).filter((r) => r.final && r.transaction === held)).toEqual([]);
      // A repeat: the finalized block (the head) holds `other` at the held transaction's nonce, so the class's pending
      // settlement is let go, and the class sends the same signed authorization again, which lands.
      vi.setSystemTime(Date.now() + 6_000);
      const repeat = await s.settle(first);
      expect(chain.sent).toHaveLength(2);
      const again = chain.sent[1]!;
      expect(repeat).toMatchObject({ success: true, transaction: again.hash });
      // The same authorization, the same call: the token's or Permit2's nonce lets it execute once.
      expect(again.input).toBe(input);
      expect(again.hash).not.toBe(other);
      // A further repeat sends nothing: final naming it where the read shows it on the finalized chain, else pending
      // naming it (the stub's Permit2 read never reads its search whole).
      vi.setSystemTime(Date.now() + 6_000);
      const last = await s.settle(first);
      expect(last).toMatchObject({ success: false, transaction: again.hash });
      expect(["invalid_transaction_state", "settlement_pending"]).toContain(last.errorReason);
      expect(chain.sent).toHaveLength(2);
    });
  }

  it("lets the dropped transaction go, and settles the payment on a repeat, where the node did not yet show it by its hash when it was sent, for a key that does not sign without sending", async () => {
    const s = await keyed(10_000, false);
    // Every lookup of the first transaction by its hash made right as it is sent finds nothing (an endpoint whose
    // answering node has not yet indexed it); the class's wait's own, made on a later block, finds it. The module's own
    // lookups follow the send, its read of the head after the send, or each other.
    let first: string | undefined;
    let hidden = 0;
    chain.unfound = new Set();
    chain.hook = async (method, params) => {
      if (method !== "eth_getTransactionByHash" || chain.sent.length === 0) return;
      const h = String(params[0]).toLowerCase();
      first ??= h;
      chain.unfound!.clear();
      const before = chain.methods.at(-2) ?? "";
      const module = ["eth_sendRawTransaction", "eth_getTransactionByHash"].includes(before) || (before === "eth_blockNumber" && chain.methods.at(-3) === "eth_sendRawTransaction");
      if (h === first && module) {
        chain.unfound!.add(h);
        hidden += 1;
      }
    };
    const { answer, held } = await takenWhileWaiting(PAYMENT_P2, PAYMENT_3009);
    chain.hook = undefined;
    expect(hidden).toBeGreaterThan(0);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held });
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_P2);
    expect(chain.sent).toHaveLength(2);
    expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
  });

  for (const window of [undefined, 64n] as const) {
    it(`lets a dropped exact transaction go on its first repeat, and settles the payment, on a node that keeps state for ${window === undefined ? "every block (archive)" : `its last ${window} blocks only`}`, async () => {
      const s = await keyed(10_000);
      const { answer, held } = await takenWhileWaiting(PAYMENT_3009, PAYMENT_P2);
      expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held });
      if (window !== undefined) {
        // A count at a numbered block further below the head than the node keeps state for is refused, as a node that
        // keeps recent state only refuses it.
        chain.hook = async (method, params) => {
          const head = 1000n + BigInt(chain.sent.length) + (chain.deeper ?? 0n);
          if (method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x") && BigInt(params[1]) < head - window) {
            throw new Error("missing trie node");
          }
        };
      }
      vi.setSystemTime(Date.now() + 6_000);
      const repeat = await s.settle(PAYMENT_3009);
      chain.hook = undefined;
      expect(chain.sent).toHaveLength(2);
      expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
    });
  }

  it("lets a dropped transaction go where the module's lookup by hash as the wait started found nothing, by its lookup once the wait ended without a receipt, for a key that does not sign without sending", async () => {
    const s = await keyed(400, false);
    // The lookup by hash as the wait starts finds nothing; the node then shows it held until the wait ends.
    let lookups = 0;
    chain.unfound = new Set();
    chain.hook = async (method, params) => {
      if (method !== "eth_getTransactionByHash" || chain.sent.length === 0) return;
      lookups += 1;
      if (lookups === 1) chain.unfound!.add(String(params[0]).toLowerCase());
      else chain.unfound!.clear();
    };
    chain.withhold = true;
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.hook = undefined;
    const held = chain.sent[0]!;
    // Dropped; another payment of the key takes its nonce and is mined, and finalized.
    chain.evicted = new Set([held.hash]);
    chain.sent.splice(0, 1);
    chain.withhold = false;
    expect(await s.settle(PAYMENT_P2)).toMatchObject({ success: true });
    expect(chain.sent[0]!.nonce).toBe(held.nonce);
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(2);
    expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
  });

  it("notes nothing from a node's answer by hash that names another transaction, so that no proof of another transaction's nonce lets the held one go", async () => {
    chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, PERMIT2]);
    node = await evmNode(chain);
    // An endpoint in front of the node whose answer to the next lookup by hash of any transaction but `swap.not` is
    // another transaction's, `swap.other`.
    let swap: { not: string; other: unknown } | undefined;
    const proxy: Server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        void (async () => {
          const call = JSON.parse(body) as { id: number; method: string; params?: unknown[] };
          if (swap !== undefined && call.method === "eth_getTransactionByHash" && String(call.params?.[0]).toLowerCase() !== swap.not) {
            const answer = swap.other;
            swap = undefined;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: answer }));
            return;
          }
          const forwarded = await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body });
          res.setHeader("content-type", "application/json");
          res.end(await forwarded.text());
        })();
      });
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    try {
      const signer = gasKey(url, "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
      settler = await settlerOf({ evm: [{ network: NETWORK, rpc: url, signer, schemes: ["exact"] }] });
      // Another payment of the key lands at nonce 0, and is finalized.
      expect(await settler.settle(PAYMENT_P2)).toMatchObject({ success: true });
      const landed = chain.sent[0]!;
      const otherTx = (await (await fetch(node.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [landed.hash] }) })).json()) as { result: unknown };
      // This payment's transaction is sent at nonce 1 and held; the endpoint answers the lookup by its hash as its wait
      // starts with the landed transaction.
      chain.withhold = true;
      swap = { not: landed.hash.toLowerCase(), other: otherTx.result };
      const answer = await settler.settle(PAYMENT_3009);
      expect(chain.sent).toHaveLength(2);
      expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: chain.sent[1]!.hash });
      expect(swap).toBeUndefined();
      // What is kept for the held transaction is its own nonce, 1, not the other transaction's.
      expect((await settler.state()).filter((r) => r.key.startsWith("sent-at:")).map((r) => [r.key, (r.value as { nonce: string }).nonce])).toEqual([[`sent-at:${chain.sent[1]!.hash}`, "1"]]);
      // A repeat: the held transaction's own nonce, 1, is not passed at the finalized block, so nothing is let go or sent.
      vi.setSystemTime(Date.now() + 6_000);
      expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: chain.sent[1]!.hash });
      expect(chain.sent).toHaveLength(2);
    } finally {
      await settler?.close();
      settler = undefined;
      await new Promise<void>((r) => proxy.close(() => r()));
    }
  });

  it("keeps nothing of a pending transaction once a repeat's wait for it ends with its own receipt", async () => {
    const s = await keyed(1_500);
    chain.withhold = true;
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const held = chain.sent[0]!.hash;
    expect((await s.state()).map((r) => r.key)).toContain(`sent-at:${held}`);
    // A repeat: the class waits for the transaction it keeps, which is mined during that wait: the node shows it once
    // the module's notes as the wait starts (the head, then the transaction by its hash) are made.
    vi.setSystemTime(Date.now() + 6_000);
    let waiting = false;
    chain.hook = async (method, params) => {
      const m = chain.methods;
      if (method === "eth_getTransactionByHash" && String(params[0]).toLowerCase() === held.toLowerCase() && m.at(-2) === "eth_blockNumber") waiting = true;
      else if (method === "eth_getTransactionReceipt" && waiting) chain.withhold = false;
    };
    const repeat = await s.settle(PAYMENT_3009);
    chain.hook = undefined;
    expect(waiting).toBe(true);
    expect(repeat).toMatchObject({ success: true, transaction: held });
    expect(chain.sent).toHaveLength(1);
    expect((await s.state()).filter((r) => r.key.startsWith("sent-at:"))).toEqual([]);
  });

  it("sends nothing on a repeat while no finalized block shows the held transaction's nonce taken, and where it then lands answers it success, the authorization spent once", async () => {
    const s = await keyed(400);
    chain.withhold = true;
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const held = chain.sent[0]!.hash;
    // The node's lookups by hash find nothing, and its finalized block trails: no fact about the nonce.
    chain.unfound = new Set([held]);
    chain.finalized = 1000n;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held });
    expect(chain.sent).toHaveLength(1);
    // It was held after all, and is mined.
    chain.unfound = undefined;
    chain.withhold = false;
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: true, transaction: held });
    expect(chain.sent).toHaveLength(1);
  });
});
