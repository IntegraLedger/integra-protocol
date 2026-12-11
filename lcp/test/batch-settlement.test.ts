// Runs x402-batch-settlement.json through the x402-batch-settlement and svm entry points, and the root pairingOf. Every
// expected value is the file's, except the pairingOf test's, which are the x402 SVM batch-settlement option table's, as
// its name says. A durable opening is the file's wire rewritten by @solana/kit (fixtures/svm-durable-nonce.ts), with
// x402-exact-solana.json's nonce; its digest is node:crypto's SHA-256 of kit's message.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import {
  compileTransactionMessage,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  isSignerRole,
  isWritableRole,
} from "@solana/kit";
import { encodeAbiParameters, hashDomain, hashTypedData, keccak256, toBytes, toEventSelector, toFunctionSelector } from "viem";
import { batchSettlementABI } from "@x402/evm/batch-settlement";
import { buildChannelConfig, computeChannelId } from "@x402/evm/batch-settlement/client";
import { privateKeyToAccount } from "viem/accounts";
import { ReaderError, type EvmReader, type EvmReceipt, type Hex } from "../src/evm.js";
import { pairingOf, type AtrHash, type Refusal } from "../src/index.js";
import {
  PAYMENT_CHANNELS,
  channelPda,
  channelVoucherMessage,
  findPda,
  openInstructionData,
  type SvmLanded,
  type SvmReader,
  type SvmRef,
} from "../src/svm.js";
import {
  CHANNEL_CONFIG_TYPEHASH,
  CHANNEL_CREATED_TOPIC,
  DEPOSITED_TOPIC,
  batchChannelCreated,
  batchChannelId,
  batchCloudflare,
  batchEvm,
  batchSvm,
  erc3009DepositNonce,
  type BatchUnsigned,
  type ChannelConfig,
} from "../src/x402-batch-settlement.js";
import * as batchSettlement from "../src/x402-batch-settlement.js";
import { withPosition, type PaymentRequired, type PaymentRequirements } from "../src/x402.js";
import { DURABLE, durableWire } from "./fixtures/svm-durable-nonce.js";
import { rowsOf } from "./rows.js";
import { noBlocks } from "./svm-chain.js";
import { atIssue, issuedAt } from "./evm-blocks.js";
import { UNSERVED_EVM } from "./unserved.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-batch-settlement.json", import.meta.url), "utf8"));
const E = V.fixed.evm;
const S = V.fixed.svm;
const H: AtrHash = V.fixed.H;
const H2: AtrHash = V.fixed.Hprime;
type Payment = Exclude<ReturnType<BatchUnsigned["complete"]>, Refusal>;
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const fromHex = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "hex"));
const b64 = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "base64"));
const refused = (code: string) => ({ refused: true, code });
const forViem = (td: unknown) => JSON.parse(JSON.stringify(td, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
// What status takes beside the reference and the reader: the act payment at the final mark.
const Q = { act: "payment", finality: "finalized" } as const;
// The option a presented payment answers: its accepted, the option issued.
const acceptedOf = (p: unknown): PaymentRequirements => (p as { accepted: PaymentRequirements }).accepted;
const evmReference = (p: unknown) => batchEvm.reference(p, acceptedOf(p));
const svmReference = (p: unknown) => batchSvm.reference(p, acceptedOf(p));
const unwrap = <T,>(v: T | { refused: true; code: string }): T => {
  if (typeof v === "object" && v !== null && "refused" in v) throw new Error((v as { code: string }).code);
  return v as T;
};

const evmDoc = (): PaymentRequired => {
  const o: PaymentRequirements = E.option;
  return unwrap(batchEvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o));
};

async function evmOpening(method?: "permit2"): Promise<{ u: BatchUnsigned; payment: Payment }> {
  const doc = evmDoc();
  const accepted: PaymentRequirements =
    method === undefined ? doc.accepts[0]! : { ...doc.accepts[0]!, extra: { ...doc.accepts[0]!.extra, assetTransferMethod: method } };
  const required = { ...doc, accepts: [accepted] };
  const u = unwrap(
    await batchEvm.build(
      {
        required,
        accepted,
        from: E.payer,
        now: E.now,
        payerAuthorizer: E.payerAuthorizer,
        deposit: BigInt(E.deposit),
        authSalt: E.authSalt,
      },
      H,
    ),
  );
  const payer = privateKeyToAccount(E.payerKey);
  const authorizer = privateKeyToAccount(E.payerAuthorizerKey);
  const s1 = await payer.signTypedData(forViem(u.requests[0]!.kind === "eip712" ? u.requests[0]!.typedData : undefined));
  const s2 = await authorizer.signTypedData(forViem(u.requests[1]!.kind === "eip712" ? u.requests[1]!.typedData : undefined));
  return { u, payment: unwrap(u.complete([s1, s2])) };
}

/** A vector's reader: its three marks, its blocks' times, and the block from which the deposit nonce reads used. */
interface VectorReader {
  readonly finalized: string;
  readonly safe: string;
  readonly latest: string;
  readonly time: { readonly base: string; readonly perBlock: string };
  readonly used: string;
}

/**
 * A reader of one receipt, for the transaction asked, at a vector reader's marks (EB7's where none is given), each block
 * at its time, whose `authorizationState` reads the deposit nonce used from block `used`, and Permit2's `nonceBitmap`
 * every bit set from it; its transaction, where `input` is given, carries that input. Its log query lists the receipt's
 * logs, in the receipt's block, as `tx`'s: the transaction the vector's reads name.
 */
function evmReaderFor(receipt: unknown, used?: bigint, input?: string, tx: Hex = EB7_TX, at: VectorReader = V.EB7.reader): EvmReader {
  const heads = { finalized: BigInt(at.finalized), safe: BigInt(at.safe), latest: BigInt(at.latest) };
  const held = receipt === null || receipt === "reader-error" ? undefined : (receipt as { status: 0 | 1; blockNumber: string; logs: EvmReceipt["logs"] });
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return {
    ...UNSERVED_EVM,
    network: "eip155:84532",
    receipt: async (asked) => {
      if (receipt === "reader-error") throw new ReaderError("transport");
      if (held === undefined) return null;
      return { transactionHash: asked, status: held.status, blockNumber: BigInt(held.blockNumber), logs: held.logs };
    },
    blockNumber: async (tag) => heads[tag],
    transaction: async (asked) => (input === undefined ? null : { hash: asked, from: E.receiverAuthorizer, to: batchSettlement.BATCH_SETTLEMENT, input: input as Hex }),
    call: async (to, _data, block) => {
      const set = to.toLowerCase() === PERMIT2_AT ? (1n << 256n) - 1n : 1n;
      return `0x${(used !== undefined && block >= used ? set : 0n).toString(16).padStart(64, "0")}` as Hex;
    },
    block: async (tag) => {
      const number = typeof tag === "bigint" ? tag : heads[tag];
      if (number > heads.latest) throw new ReaderError("transport", "no such block");
      return { number, timestamp: BigInt(at.time.base) + BigInt(at.time.perBlock) * number, hash: atIssue(number).hash };
    },
    logs: async (f) => {
      if (held === undefined || held.status !== 1) return [];
      const block = BigInt(held.blockNumber);
      if (block < f.fromBlock || block > f.toBlock || block > heads.latest) return [];
      return held.logs.flatMap((l, logIndex) =>
        (f.address === undefined || same(f.address, l.address)) && f.topics.every((t, i) => t === null || (l.topics[i] !== undefined && same(t, l.topics[i]!)))
          ? [{ ...l, transactionHash: tx, blockNumber: block, logIndex }]
          : [],
      );
    },
  };
}
const PERMIT2_AT = "0x000000000022d473030f116ddee9f6b43ac78ba3";
/** The transaction EB7's reads name. */
const EB7_TX = ("0x" + "ab".repeat(32)) as Hex;

// x402's batch-settlement EVM payloads written by hand (x402 751590a2, scheme_batch_settlement_evm.md L118-221; the
// steward SDK's Permit2 deposit, client/permit2.ts L37-50 and L77-90) in x402 v2's PaymentPayload (§5.2.1): each EB
// complete's payment is held to its vector value whole, as JSON text.
const voucherOf = () => ({ channelId: V.EB1.channelId, maxClaimableAmount: V.EB2.maxClaimableAmount, signature: V.EB2.signature });
const paymentOf = (accepted: PaymentRequirements, payload: Record<string, unknown>) => ({
  x402Version: 2,
  resource: V.fixed.resource,
  accepted,
  payload,
  extensions: evmDoc().extensions,
});

describe("x402-batch-settlement.json: EVM", () => {
  it("EB1: the channel id", () => {
    expect(keccak256(toBytes(E.channelConfigType))).toBe(CHANNEL_CONFIG_TYPEHASH);
    const config: ChannelConfig = E.config;
    expect(batchChannelId(84532, config)).toBe(V.EB1.channelId);
    expect(hashDomain({
      domain: { name: "x402 Batch Settlement", version: "1", chainId: 84532n, verifyingContract: "0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003" },
      types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] },
    })).toBe(V.EB1.domainSeparator);
    expect(batchChannelId(8453, config)).toBe(V.EB1.onBase8453);
    expect(batchChannelId(84532, { ...config, salt: H2 })).toBe(V.EB1.withHprime);
  });

  it("EB2 and EB3: the opening's ERC-3009 deposit and voucher", async () => {
    expect(erc3009DepositNonce(V.EB1.channelId, E.authSalt)).toBe(V.EB3.depositNonce);
    const { u, payment } = await evmOpening();
    const [auth, voucher] = u.requests;
    // The opening carries the preimage of the channel id both signatures name.
    expect(batchChannelId(84532, u.config!)).toBe(V.EB1.channelId);
    expect(erc3009DepositNonce(V.EB1.channelId, u.authSalt!)).toBe(V.EB3.depositNonce);
    expect(hashTypedData(forViem(auth!.kind === "eip712" ? auth!.typedData : undefined))).toBe(V.EB3.digest);
    expect(hashTypedData(forViem(voucher!.kind === "eip712" ? voucher!.typedData : undefined))).toBe(V.EB2.digest);
    const p = payment.payload as Record<string, any>;
    expect(p["deposit"].authorization.erc3009Authorization.signature).toBe(V.EB3.signature);
    expect(p["voucher"].signature).toBe(V.EB2.signature);
    expect(p["voucher"].maxClaimableAmount).toBe(V.EB2.maxClaimableAmount);
    expect(p["deposit"].authorization.erc3009Authorization.validBefore).toBe(E.validBefore);
    const byHand = paymentOf(E.option, {
      type: "deposit",
      channelConfig: E.config,
      voucher: voucherOf(),
      deposit: { amount: E.deposit, authorization: { erc3009Authorization: { validAfter: "0", validBefore: E.validBefore, salt: E.authSalt, signature: V.EB3.signature } } },
    });
    expect(JSON.stringify(V.EB3.expectPayload)).toBe(JSON.stringify(byHand));
    expect(JSON.stringify(payment)).toBe(JSON.stringify(V.EB3.expectPayload));
  });

  // ECMA-262 RegExp.prototype.test applies ToString to its argument, so ["0x…"] reads as its one element: each guard
  // reads the type first, and the array is refused as the number 42 is.
  it("EB3's authSalt, or a channelId or authSalt given to erc3009DepositNonce, as a one-element array is refused", async () => {
    const doc = evmDoc();
    const choice = { required: doc, accepted: doc.accepts[0]!, from: E.payer, now: E.now, payerAuthorizer: E.payerAuthorizer, deposit: BigInt(E.deposit) };
    const row = (V.agreedRefusals.rows as { case: string; expect: string }[]).find((r) => r.case.startsWith("EVM build with an authSalt"))!;
    for (const authSalt of [[E.authSalt], 42]) {
      expect(await batchEvm.build({ ...choice, authSalt } as never, H), String(authSalt)).toEqual(refused(row.expect));
    }
    expect(erc3009DepositNonce([V.EB1.channelId] as never, E.authSalt)).toEqual(refused("evm/field-malformed"));
    expect(erc3009DepositNonce(V.EB1.channelId, [E.authSalt] as never)).toEqual(refused("evm/field-malformed"));
  });

  it("EB4: the Permit2 deposit", async () => {
    const { u, payment } = await evmOpening("permit2");
    expect(BigInt(u.authSalt!)).toBe(BigInt(V.EB4.nonce));
    expect(hashTypedData(forViem(u.requests[0]!.kind === "eip712" ? u.requests[0]!.typedData : undefined))).toBe(V.EB4.digest);
    const a = (payment.payload as Record<string, any>)["deposit"].authorization.permit2Authorization;
    expect([a.nonce, a.deadline]).toEqual([V.EB4.nonce, V.EB4.deadline]);
    expect(await batchEvm.bound(payment)).toBe(H);
    expect(a.signature).toBe(V.EB4.signature);
    const byHand = paymentOf({ ...E.option, extra: { ...E.option.extra, assetTransferMethod: "permit2" } }, {
      type: "deposit",
      channelConfig: E.config,
      voucher: voucherOf(),
      deposit: {
        amount: E.deposit,
        authorization: {
          permit2Authorization: {
            from: E.payer,
            permitted: { token: E.config.token, amount: E.deposit },
            spender: "0x4020425FAf3B746C082C2f942b4E5159887B0005",
            nonce: V.EB4.nonce,
            deadline: V.EB4.deadline,
            witness: { channelId: V.EB1.channelId },
            signature: V.EB4.signature,
          },
        },
      },
    });
    expect(JSON.stringify(V.EB4.expectPayload)).toBe(JSON.stringify(byHand));
    expect(JSON.stringify(payment)).toBe(JSON.stringify(V.EB4.expectPayload));
  });

  it("EB6: buildWithin's voucher and refund completes, byte for byte the scheme's payloads", async () => {
    const doc = evmDoc();
    const within = (refund?: { amount?: bigint }) =>
      batchEvm.buildWithin(
        { required: doc, accepted: doc.accepts[0]!, channelConfig: E.config, maxClaimableAmount: 1000n, ...(refund === undefined ? {} : { refund }) },
        H,
      );
    const voucher = unwrap(await within());
    expect(hashTypedData(forViem(voucher.requests[0]!.kind === "eip712" ? voucher.requests[0]!.typedData : undefined))).toBe(V.EB2.digest);
    const byHandVoucher = paymentOf(E.option, { type: "voucher", channelConfig: E.config, voucher: voucherOf() });
    expect(JSON.stringify(V.EB6.expectVoucherPayload)).toBe(JSON.stringify(byHandVoucher));
    expect(JSON.stringify(unwrap(voucher.complete([V.EB2.signature])))).toBe(JSON.stringify(V.EB6.expectVoucherPayload));
    const refund = unwrap(await within({ amount: BigInt(V.EB6.refundAmount) }));
    const byHandRefund = paymentOf(E.option, { type: "refund", channelConfig: E.config, voucher: voucherOf(), amount: V.EB6.refundAmount });
    expect(JSON.stringify(V.EB6.expectRefundPayload)).toBe(JSON.stringify(byHandRefund));
    expect(JSON.stringify(unwrap(refund.complete([V.EB2.signature])))).toBe(JSON.stringify(V.EB6.expectRefundPayload));
  });

  it("EB5: the event topics and the config's data", () => {
    expect(toEventSelector(V.EB5.channelCreatedDeclaration)).toBe(CHANNEL_CREATED_TOPIC);
    expect(V.EB5.depositedTopic).toBe(DEPOSITED_TOPIC);
    expect(createHash("sha256").update(fromHex(V.EB5.configData.slice(2))).digest("hex")).toBe(V.EB5.configDataSha256);
    expect(V.EB5.configData.slice(2 + 6 * 64)).toBe(H.slice(2));
  });

  it("EB6: bound and the channel members", async () => {
    const { payment } = await evmOpening();
    expect(await batchEvm.bound(payment)).toBe(V.EB6.expectBound);
    expect(batchEvm.channel.kind(payment)).toBe(V.EB6.expectKindDeposit);
    expect(await batchEvm.channel.ref(payment)).toEqual(V.EB6.expectRef);
    const p = payment.payload as Record<string, any>;
    const voucherPayment: Payment = { ...payment, payload: { type: "voucher", channelConfig: p["channelConfig"], voucher: p["voucher"] } };
    expect(batchEvm.channel.kind(voucherPayment)).toBe(V.EB6.expectKindVoucher);
    expect(await batchEvm.channel.boundWithin(voucherPayment)).toBe(V.EB6.expectBoundWithin);
    expect(batchEvm.channel.kind({ ...voucherPayment, payload: { ...voucherPayment.payload, type: "refund" } })).toBe(V.EB6.expectKindRefund);
    expect(
      batchEvm.channel.kind({ ...voucherPayment, payload: { ...voucherPayment.payload, type: "refund", amount: V.EB6.refundAmount } }),
    ).toBe(V.EB6.expectKindPartialRefund);
  });

  it("EB6 plant: a voucher under another agreement is never read as this channel's", async () => {
    const { payment } = await evmOpening();
    const p = payment.payload as Record<string, any>;
    const other = { ...payment, payload: { type: "voucher", channelConfig: { ...p["channelConfig"], salt: H2 }, voucher: p["voucher"] } };
    expect(await batchEvm.channel.ref(other)).toEqual(refused(V.EB6.plant.expect));
    expect(await batchEvm.channel.boundWithin(other)).toEqual(refused(V.EB6.plant.expect));
    const matched = { ...other, payload: { ...other.payload, voucher: { ...p["voucher"], channelId: V.EB6.plant.matchedChannelId } } };
    expect(await batchEvm.channel.boundWithin(matched)).toBe(V.EB6.plant.expectBoundWithinMatched);
    expect(await batchEvm.channel.boundWithin(matched)).not.toBe(H);
  });

  it("EB7: status from what landed: the opening, a later deposit into the channel with and without the payer's transfer, and another contract's log", async () => {
    const { payment } = await evmOpening();
    const ref = unwrap(await evmReference(payment));
    expect([ref.channel, ref.nonce, ref.amount]).toEqual([V.EB1.channelId, V.EB3.depositNonce, V.fixed.evm.deposit]);
    const tx = ("0x" + "ab".repeat(32)) as Hex;
    const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
    const used = BigInt(V.EB7.reader.used);
    expect(plain(await batchEvm.status({ ...ref, transaction: tx }, evmReaderFor(V.EB7.fullCall.receipt, used), Q))).toEqual(V.EB7.fullCall.expect);
    for (const row of [V.EB7.laterDeposit, V.EB7.laterDepositByPayer, V.EB7.plantOtherContract]) {
      expect(plain(await batchEvm.status({ ...ref, transaction: tx }, evmReaderFor(row.receipt), Q)), row.case).toEqual(row.expect);
    }
    expect(V.EB7.fullCall.receipt.logs[3]).toEqual(V.EB8.log);
    expect(V.EB7.fullCall.receipt.logs[0].topics[2]).toBe(V.EB3.depositNonce);
  });

  it("EB7: reference takes the option's payTo as the payee, and refuses an option without one after the payment", async () => {
    const { payment } = await evmOpening();
    const ref = unwrap(await batchEvm.reference(payment, E.option));
    expect(ref.payee).toBe(E.option.payTo);
    const { payTo: _payTo, ...noPayee } = E.option as PaymentRequirements;
    expect(await batchEvm.reference(payment, noPayee as PaymentRequirements)).toEqual(refused("x402/option-malformed"));
    expect(await batchEvm.reference({ x402Version: 1 }, noPayee as PaymentRequirements)).toEqual(refused("x402/not-v2"));
  });

  // The position at issue is a member of the opening's option like any other (read-status rule 4): `reference` takes it
  // from the option it is given, the seller's, and an accepted whose position the buyer changed or dropped is another
  // option.
  it("EB7: reference gives the position at issue the opening's option states, and refuses an accepted whose position the buyer changed", async () => {
    const { payment } = await evmOpening();
    const stated = { number: "69871048", hash: "0xd6e68ae65fe772fd62dc35fd7eafb4590598375916642db018ed825134fe50f4" };
    const option = withPosition(acceptedOf(payment), stated) as PaymentRequirements;
    const issued = { ...(payment as object), accepted: option };
    expect(unwrap(await batchEvm.reference(issued, option)).position).toEqual({ number: 69871048n, hash: stated.hash });
    const changed = withPosition(acceptedOf(payment), { ...stated, number: "23904052" }) as PaymentRequirements;
    expect(await batchEvm.reference({ ...(payment as object), accepted: changed }, option)).toEqual(refused("x402/accepted-not-option"));
    expect(await batchEvm.reference(payment, option)).toEqual(refused("x402/accepted-not-option"));
  });

  it("EB7: reference refuses an opening whose accepted is not the option it is given, after the payment and the payee", async () => {
    const { payment } = await evmOpening();
    const other = { ...E.option, amount: "1001" } as PaymentRequirements;
    expect(await batchEvm.reference(payment, other)).toEqual(refused("x402/accepted-not-option"));
    const { payTo: _payTo, ...noPayee } = other;
    expect(await batchEvm.reference(payment, noPayee as PaymentRequirements)).toEqual(refused("x402/option-malformed"));
    // The same option in another member order is the option: RFC 8785 form is compared.
    const reordered = Object.fromEntries(Object.entries(acceptedOf(payment)).reverse()) as PaymentRequirements;
    expect((unwrap(await batchEvm.reference(payment, reordered)) as { channel: string }).channel).toBe(V.EB1.channelId);
  });

  it("EB7: the read takes the channel's payer, receiver and token as its id commits to them: a reference whose config is not its channel's is unparseable", async () => {
    const { payment } = await evmOpening();
    const ref = { ...unwrap(await evmReference(payment)), transaction: ("0x" + "ab".repeat(32)) as Hex };
    const reader = () => evmReaderFor(V.EB7.fullCall.receipt, BigInt(V.EB7.reader.used));
    expect((await batchEvm.status(ref, reader(), Q)).state).toBe("settled");
    for (const [member, value] of [
      ["receiver", E.receiverAuthorizer],
      ["payer", E.payerAuthorizer],
      ["asset", E.receiver],
      ["withdrawDelay", 901],
    ] as const) {
      expect(await batchEvm.status({ ...ref, [member]: value } as never, reader(), Q), member).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
    // A reference on a network that is not eip155:<chain id> holds no channel id: unparseable, never thrown.
    const odd = { network: "eip155:x", receipt: async () => null } as unknown as EvmReader;
    expect(await batchEvm.status({ ...ref, network: "eip155:x" } as never, odd, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("EB7: the search reads the receipt of a ChannelCreated whose config's salt is H, or whose data it cannot decode, and of no other channel's opening", async () => {
    const { payment } = await evmOpening();
    const ref = unwrap(await evmReference(payment));
    const word = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
    const configData = (c: ChannelConfig) =>
      `0x${[c.payer, c.payerAuthorizer, c.receiver, c.receiverAuthorizer, c.token].map(word).join("")}${BigInt(c.withdrawDelay).toString(16).padStart(64, "0")}${c.salt.slice(2)}` as Hex;
    const carrying: ChannelConfig = { ...E.config, payer: E.payerAuthorizer };
    const otherSalt: ChannelConfig = { ...E.config, salt: H2 };
    const created = (c: ChannelConfig) => ({ address: batchSettlement.BATCH_SETTLEMENT, topics: [CHANNEL_CREATED_TOPIC, batchChannelId(84532, c) as Hex], data: configData(c) });
    const tx = (b: string) => `0x${b.repeat(32)}` as Hex;
    const entries = [
      { ...created(otherSalt), transactionHash: tx("01"), blockNumber: 101n, logIndex: 0 },
      { ...created(carrying), transactionHash: tx("02"), blockNumber: 102n, logIndex: 0 },
      { address: batchSettlement.BATCH_SETTLEMENT, topics: [CHANNEL_CREATED_TOPIC, tx("77")], data: "0x" as Hex, transactionHash: tx("03"), blockNumber: 103n, logIndex: 0 },
    ];
    const asked: string[] = [];
    const reader: EvmReader = {
      ...evmReaderFor(null),
      block: async (at) => {
        const number = at === "latest" ? 110n : at === "safe" ? 105n : at === "finalized" ? 100n : (at as bigint);
        return { number, timestamp: 1n, hash: atIssue(number).hash };
      },
      logs: async (f) => (f.topics[0]?.toLowerCase() === CHANNEL_CREATED_TOPIC.toLowerCase() ? entries : []),
      receipt: async (h) => {
        asked.push(h);
        const e = entries.find((x) => x.transactionHash === h)!;
        return { transactionHash: e.transactionHash, status: 1, blockNumber: e.blockNumber, logs: [{ address: e.address, topics: e.topics, data: e.data }] };
      },
    };
    const answer = await batchEvm.status(issuedAt(ref, 99n), reader, Q);
    expect(asked.sort()).toEqual([tx("02"), tx("03")]);
    expect(answer).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("EB7: another channel's opening carrying H is the payer's only with the payer's transfer of its deposit, since the channel contract takes any collector", async () => {
    const { payment } = await evmOpening();
    const ref = { ...unwrap(await evmReference(payment)), transaction: ("0x" + "ab".repeat(32)) as Hex };
    const word = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
    const other: ChannelConfig = { ...E.config, payerAuthorizer: E.receiverAuthorizer };
    const id = batchChannelId(84532, other) as Hex;
    const data = `0x${[other.payer, other.payerAuthorizer, other.receiver, other.receiverAuthorizer, other.token].map(word).join("")}${(900).toString(16).padStart(64, "0")}${H.slice(2)}` as Hex;
    const created = { address: batchSettlement.BATCH_SETTLEMENT, topics: [CHANNEL_CREATED_TOPIC, id], data };
    const deposited = { address: batchSettlement.BATCH_SETTLEMENT, topics: [DEPOSITED_TOPIC, id, `0x${word(E.receiverAuthorizer)}`], data: `0x${(100000).toString(16).padStart(64, "0").repeat(2)}` as Hex };
    const transfer = (from: string) => ({
      address: E.token,
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", `0x${word(from)}`, `0x${word(batchSettlement.BATCH_SETTLEMENT)}`],
      data: `0x${(100000).toString(16).padStart(64, "0")}` as Hex,
    });
    const read = (logs: unknown[]) => batchEvm.status(ref, evmReaderFor({ status: 1, blockNumber: "100", logs }), Q);
    // Funded by another account through a collector of its own: no signer is shown, and no sale settles on it; the
    // deposit authorization's nonce reads unused before its validBefore, so the answer is `instrument-live`
    // (read-status rule 22).
    expect(await read([transfer(E.receiverAuthorizer), created, deposited])).toMatchObject({
      state: "pending",
      reason: "instrument-live",
      foreign: [{ transaction: ref.transaction, reason: "other-signer" }],
    });
    expect(((await read([transfer(E.receiverAuthorizer), created, deposited])) as unknown as { foreign: { signer?: string }[] }).foreign[0]!.signer).toBeUndefined();
    // With the payer's transfer it is the payer's opening of another channel under H: settled, presented no.
    expect(await read([transfer(E.payer), created, deposited])).toMatchObject({ state: "settled", presented: "no", signer: E.payer.toLowerCase() });
  });

  it("EB7: the settled deposit is settled at or before the position at issue, as after it: an act decides wherever it lies", async () => {
    const { payment } = await evmOpening();
    const ref = { ...unwrap(await evmReference(payment)), transaction: ("0x" + "ab".repeat(32)) as Hex };
    const read = (after: bigint) => batchEvm.status(issuedAt(ref, after), evmReaderFor(V.EB7.fullCall.receipt, BigInt(V.EB7.reader.used)), Q);
    // The opening carries H, bound in what the payer signed: it is answered settled at or before the position at issue
    // included, the position bounding the search, never the act (read-status rule 16).
    const settled = { state: "settled", transaction: ref.transaction, position: 100n, finality: "finalized", foreign: [] };
    expect(await read(100n)).toMatchObject(settled);
    expect(await read(99n)).toMatchObject(settled);
  });

  // docs/guides/rails.md, "Reading settlement": a reader answer out of its form is the code the rail gives a failed
  // read, evm/unreadable, a read to repeat. A ChannelCreated log from the channel contract whose data does not hash to
  // the id in its topic, or is not seven words, is such an answer; batchChannelCreated, given the same log, names why.
  it("EB8: recover", async () => {
    const tx = ("0x" + "cd".repeat(32)) as Hex;
    const ok = evmReaderFor(V.EB7.fullCall.receipt, undefined, undefined, tx);
    expect(await batchEvm.recover({ network: "eip155:84532", tx, option: E.option }, ok)).toBe(V.EB8.expect);
    const bad = evmReaderFor({ status: 1, blockNumber: "100", logs: V.EB7.fullCall.receipt.logs.map((l: unknown) => (JSON.stringify(l) === JSON.stringify(V.EB8.log) ? V.EB8.word0Changed : l)) }, undefined, undefined, tx);
    expect(await batchEvm.recover({ network: "eip155:84532", tx, option: E.option }, bad)).toEqual(refused(V.EB8.expectWord0));
    expect(batchChannelCreated(V.EB8.word0Changed, 84532)).toEqual(refused("evm/channel-id-mismatch"));
    const short = { ...V.EB8.log, data: (V.EB8.log.data as string).slice(0, -2) };
    const shortRead = evmReaderFor({ status: 1, blockNumber: "100", logs: V.EB7.fullCall.receipt.logs.map((l: unknown) => (JSON.stringify(l) === JSON.stringify(V.EB8.log) ? short : l)) }, undefined, undefined, tx);
    expect(await batchEvm.recover({ network: "eip155:84532", tx, option: E.option }, shortRead)).toEqual(refused("evm/unreadable"));
    expect(batchChannelCreated(short, 84532)).toEqual(refused("evm/field-malformed"));
  });

  it("EB8: recover requires the payer's transfer of the channel's deposit, at or below the final mark", async () => {
    const tx = ("0x" + "cd".repeat(32)) as Hex;
    const full = V.EB7.fullCall.receipt;
    const at = (logs: unknown[], blockNumber = "100") => evmReaderFor({ status: 1, blockNumber, logs }, undefined, undefined, tx);
    const recover = (r: EvmReader) => batchEvm.recover({ network: "eip155:84532", tx, option: E.option }, r);
    const transfer = full.logs[1];
    const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
    for (const [label, logs] of [
      ["the ChannelCreated alone", [V.EB8.log]],
      ["without the payer's transfer to the collector", full.logs.filter((_: unknown, i: number) => i !== 1)],
      ["the payer's transfer of another amount", full.logs.map((l: unknown, i: number) => (i === 1 ? { ...transfer, data: word(99999n) } : l))],
      ["a transfer of the amount from another account", full.logs.map((l: unknown, i: number) => (i === 1 ? { ...transfer, topics: [transfer.topics[0], full.logs[2].topics[1], transfer.topics[2]] } : l))],
      ["without the channel's Deposited", full.logs.filter((_: unknown, i: number) => i !== 4)],
    ] as const) {
      expect(await recover(at(logs as unknown[])), label).toEqual(refused("evm/no-payer-deposit"));
      expect(await recover(at(logs as unknown[], "101")), `${label}, above the final mark`).toEqual(refused("evm/not-final"));
    }
    // Through Permit2 the payer's transfer goes to the channel contract itself.
    const viaPermit2 = [{ ...transfer, topics: [transfer.topics[0], transfer.topics[1], full.logs[2].topics[2]] }, full.logs[3], full.logs[4]];
    expect(await recover(at(viaPermit2))).toBe(V.EB8.expect);
  });
});

describe("x402-batch-settlement.json EB10: the refund-authorizer mode", () => {
  const R = V.EB10;
  const option: PaymentRequirements = R.option;
  const network = "eip155:84532" as const;
  const tx = R.transaction as Hex;
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  const lower = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "string" ? v.toLowerCase() : v)));
  const doc = () => unwrap(batchEvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [option] }, H, V.fixed.link, option));
  async function opening(method: "eip3009" | "permit2", authSalt: string = R.packing[0].entropy) {
    const placed = doc();
    const accepted = method === "eip3009" ? placed.accepts[0]! : { ...placed.accepts[0]!, extra: { ...placed.accepts[0]!.extra, assetTransferMethod: "permit2" } };
    const u = unwrap(
      await batchEvm.build(
        { required: { ...placed, accepts: [accepted] }, accepted, from: E.payer, now: E.now, payerAuthorizer: E.payerAuthorizer, deposit: BigInt(E.deposit), authSalt: authSalt as Hex },
        H,
      ),
    );
    const td = (i: number) => forViem(u.requests[i]!.kind === "eip712" ? u.requests[i]!.typedData : undefined);
    const s1 = await privateKeyToAccount(E.payerKey).signTypedData(td(0));
    const s2 = await privateKeyToAccount(E.payerAuthorizerKey).signTypedData(td(1));
    return { u, digest: hashTypedData(td(0)), payment: unwrap(u.complete([s1, s2])) };
  }

  it("the stock client's channel config: its packed salt and channel id, and the ERC-3009 deposit nonce for H", () => {
    for (const row of R.packing) {
      const config = buildChannelConfig({ signer: { address: E.payer }, salt: row.entropy, payerAuthorizer: E.payerAuthorizer } as never, option as never);
      expect(config).toEqual(row.expectChannelConfig);
      expect(computeChannelId(config as never, option.network)).toBe(row.expectChannelId);
      expect(batchChannelId(84532, lower(config))).toBe(row.expectChannelId);
      expect(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [row.expectChannelId, BigInt(H)]))).toBe(row.expectDepositNonce);
      expect(erc3009DepositNonce(row.expectChannelId, H)).toBe(row.expectDepositNonce);
    }
    // The deposit call's selector is the stock ABI's.
    expect(toFunctionSelector(batchSettlementABI.find((x) => x.type === "function" && x.name === "deposit") as never)).toBe(R.eip3009.input.slice(0, 10));
  });

  it("build packs the channel salt as the stock client does, from either entropy, and puts H in the deposit authorization", async () => {
    for (const row of R.packing) {
      const { payment } = await opening("eip3009", row.entropy);
      const p = payment.payload as Record<string, any>;
      expect(lower(p["channelConfig"])).toEqual(lower(row.expectChannelConfig));
      expect(p["voucher"].channelId).toBe(row.expectChannelId);
      expect(p["deposit"].authorization.erc3009Authorization.salt).toBe(H);
    }
    for (const method of ["eip3009", "permit2"] as const) {
      const { payment, digest } = await opening(method);
      expect(digest, method).toBe(R[method].digest);
      expect(JSON.stringify(payment), method).toBe(JSON.stringify(R[method].expectPayload));
      expect(await batchEvm.bound(payment), method).toBe(R[method].expectBound);
      expect(unwrap(await evmReference(payment)), method).toEqual(R[method].expectRef);
    }
    expect((R.permit2.expectPayload.payload.deposit.authorization.permit2Authorization.nonce as string)).toBe(BigInt(H).toString());
    expect(R.eip3009.expectRef.nonce).toBe(R.packing[0].expectDepositNonce);
  });

  it("bound, reference and buildWithin refuse a channel under the mode whose salt does not end in its refund authorizer; a later payment carries no H", async () => {
    const { payment } = await opening("eip3009");
    const p = payment.payload as Record<string, any>;
    // The opening the pairing wrote before this mode was read: the channel salt H, unpacked.
    const unpacked = { ...p["channelConfig"], salt: H };
    const id = batchChannelId(84532, unpacked) as Hex;
    const plantedOpening = { ...payment, payload: { ...p, channelConfig: unpacked, voucher: { ...p["voucher"], channelId: id } } };
    expect(await batchEvm.bound(plantedOpening)).toEqual(refused("x402/channel-id-mismatch"));
    expect(await evmReference(plantedOpening)).toEqual(refused("x402/channel-id-mismatch"));
    const voucher = { ...payment, payload: { type: "voucher", channelConfig: p["channelConfig"], voucher: p["voucher"] } };
    expect(await batchEvm.channel.boundWithin(voucher)).toEqual(refused("x402/not-bound-within"));
    expect(await batchEvm.channel.ref(voucher)).toEqual({ network: option.network, channel: R.packing[0].expectChannelId });
    const within = (config: unknown) =>
      batchEvm.buildWithin({ required: doc(), accepted: doc().accepts[0]!, channelConfig: config as never, maxClaimableAmount: 2000n }, H);
    expect(unwrap(await within(p["channelConfig"])).requests).toHaveLength(1);
    expect(await within(unpacked)).toEqual(refused("x402/channel-id-mismatch"));
  });

  it("status and recover read H from what landed: the deposit authorization's use and the deposit call", async () => {
    for (const method of ["eip3009", "permit2"] as const) {
      const ref = { ...(R[method].expectRef as object), transaction: tx } as never;
      const reader = (logs = R[method].receipt.logs, input: string = R[method].input) =>
        evmReaderFor({ ...R[method].receipt, logs }, BigInt(R.reader.used), input, R.transaction, R.reader);
      expect(plain(await batchEvm.status(ref, reader(), Q)), method).toEqual(R[method].expectStatus);
      expect(await batchEvm.recover({ network, tx, option }, reader()), method).toBe(R[method].expectRecover);
      // Under an option of the other mode the transaction carries the packed salt in H's place.
      expect(await batchEvm.recover({ network, tx, option: E.option }, reader()), method).toBe(R[method].expectPayload.payload.channelConfig.salt);
      expect(await batchEvm.recover({ network, tx, option }, reader(undefined, "0x")), method).toEqual(refused("evm/no-deposit-call"));
      // The collector data's value changed: the token logged no use of its nonce, or Permit2 set no bit for it.
      const at = R[method].input.indexOf(H.slice(2));
      const changed = R[method].input.slice(0, at) + "00" + R[method].input.slice(at + 2);
      expect(await batchEvm.recover({ network, tx, option }, method === "eip3009" ? reader(undefined, changed) : evmReaderFor(R[method].receipt, 101n, R[method].input, R.transaction, R.reader)), method).toEqual(
        refused(method === "eip3009" ? "evm/no-authorization-use" : "evm/nonce-not-used"),
      );
    }
  });

  it("the filter refuses an option whose extra.refundAuthorizer is present and is no address, at read and at advertise", () => {
    const bad = { ...option, extra: { ...option.extra, refundAuthorizer: "0x1234" } } as PaymentRequirements;
    const document = { ...doc(), accepts: [bad] } as PaymentRequired;
    expect(batchEvm.read(document)).toEqual(refused("x402/no-payable-option"));
    expect(batchEvm.advertise(document, H, V.fixed.link, bad)).toEqual(refused("x402/option-malformed"));
  });
});

const svmPayment = (payload: Record<string, unknown>): Payment => ({
  x402Version: 2,
  accepted: V.ES4.accepted,
  payload: payload as Payment["payload"],
});
const landed = (wire: Uint8Array, err: unknown = null): SvmLanded => ({ wire, err, loaded: { writable: [], readonly: [] }, inner: [] });
/** A Solana status read's query: the act payment at the final mark. */
const FINAL = { act: "payment", finality: "finalized" } as const;
function svmReaderFor(at: "finalized" | null, l: SvmLanded, txid: string): SvmReader {
  return {
    network: V.ES5.network,
    transaction: async (sig) => (sig === txid && at !== null ? l : { notFound: true as const }),
    signatures: async () => [],
    block: noBlocks,
    slot: async () => 0n,
    firstAvailableBlock: async () => 0n,
    account: async () => {
      throw new Error("this reference names no nonce account");
    },
  };
}

describe("x402-batch-settlement.json: SVM", () => {
  /** A compiled message decompiled: fee payer, blockhash, and each instruction's program, accounts and data. */
  const decoded = (message: Uint8Array) => {
    const m = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(message));
    type Ix = { programAddress: string; accounts?: readonly { address: string; role: number }[]; data?: Uint8Array };
    return {
      feePayer: m.feePayer.address as string,
      blockhash: (m.lifetimeConstraint as { blockhash: string }).blockhash,
      instructions: (m.instructions as readonly Ix[]).map((ix) => ({
        program: ix.programAddress,
        accounts: (ix.accounts ?? []).map((a) => ({
          address: a.address,
          signer: isSignerRole(a.role as Parameters<typeof isSignerRole>[0]),
          writable: isWritableRole(a.role as Parameters<typeof isWritableRole>[0]),
        })),
        data: hex(ix.data ?? new Uint8Array()),
      })),
    };
  };

  it("ES6: a full refund carries the voucher, and the request_close only on the retry, byte for byte as @solana/kit compiles it (x402 751590a2, scheme_batch_settlement_svm.md L626-636; steward client/channel.ts:281-312)", async () => {
    const S6 = V.ES6;
    const withMemo = V.ES4.accepted as PaymentRequirements;
    const { memo: _memo, ...noMemoExtra } = withMemo.extra as Record<string, unknown>;
    const withoutMemo = { ...withMemo, extra: noMemoExtra } as PaymentRequirements;
    const seed = Uint8Array.from(Buffer.from(V.fixed.svm.payerSeed, "hex"));
    const within = (accepted: PaymentRequirements, extra: Record<string, unknown> = {}) =>
      batchSvm.buildWithin(
        {
          required: { x402Version: 2, resource: V.fixed.resource, accepts: [accepted] },
          accepted,
          channelConfig: V.ES4.config,
          maxClaimableAmount: 1000n,
          refund: {},
          ...extra,
        },
        V.fixed.H,
      );

    const c = await within(withMemo);
    if ("refused" in c) throw new Error(c.code);
    expect(c.requests.map((r) => r.kind)).toEqual(["ed25519-raw"]);
    const vr = c.requests[0]!;
    if (vr.kind !== "ed25519-raw") throw new Error(vr.kind);
    expect(hex(vr.message)).toBe(V.ES3.message);
    expect(vr.signer).toBe(V.ES4.config.payerAuthorizer);
    const vs = ed25519.sign(vr.message, seed);
    const cp = c.complete([base58.encode(vs)]);
    if ("refused" in cp) throw new Error(cp.code);
    expect(Object.keys(cp.payload).sort()).toEqual(S6.cooperative.payloadMembers);
    expect(cp.payload["type"]).toBe("refund");
    expect(cp.payload["channelConfig"]).toEqual(V.ES4.config);
    expect(cp.payload["voucher"]).toEqual({ channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: base58.encode(vs) });
    expect(batchSvm.channel.kind(cp)).toBe(S6.cooperative.expectKind);
    expect(await batchSvm.channel.ref(cp)).toEqual(V.ES4.expectRef);

    const u = await within(withMemo, { recentBlockhash: V.fixed.svm.blockhash });
    if ("refused" in u) throw new Error(u.code);
    expect(u.requests.map((r) => r.kind)).toEqual(["solana-message", "ed25519-raw"]);
    const req = u.requests[0]!;
    if (req.kind !== "solana-message") throw new Error(req.kind);
    const solders = b64(V.ES4.closeWireBase64);
    expect(decoded(req.message)).toEqual(decoded(solders.subarray(1 + 64 * solders[0]!)));
    // Each request_close is held byte for byte to buildMessageSha256: @solana/kit's compilation of ES4's close message
    // (without its Memo v3 instruction for withoutMemo), the compiler of the steward SDK's request_close
    // (typescript/packages/mechanisms/svm/src/payment-channels/close.ts L66-92 at x402 751590a2).
    const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const kitClose = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(solders.subarray(1 + 64 * solders[0]!)));
    const kitNoMemo = { ...kitClose, instructions: kitClose.instructions.filter((ix) => ix.programAddress !== "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr") };
    const kitCloseBytes = Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(kitClose)));
    const kitNoMemoBytes = Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(kitNoMemo)));
    expect(sha256(kitCloseBytes)).toBe(S6.withMemo.buildMessageSha256);
    expect(sha256(kitNoMemoBytes)).toBe(S6.withoutMemo.buildMessageSha256);
    // Each wire complete writes is held byte for byte to buildWireSha256, the Solana transaction format written by hand
    // in Python; here each is written again from @solana/kit's message: the count 2, the fee payer's empty slot, the
    // payer's signature, then the message.
    const wireByHand = (m: Uint8Array) => Uint8Array.from([2, ...new Uint8Array(64), ...ed25519.sign(m, seed), ...m]);
    expect(sha256(wireByHand(kitCloseBytes))).toBe(S6.withMemo.buildWireSha256);
    expect(sha256(wireByHand(kitNoMemoBytes))).toBe(S6.withoutMemo.buildWireSha256);
    expect(sha256(req.message)).toBe(S6.withMemo.buildMessageSha256);
    const sig = ed25519.sign(req.message, seed);
    const p = u.complete([base58.encode(sig), base58.encode(vs)]);
    if ("refused" in p) throw new Error(p.code);
    expect(sha256(b64(p.payload["transaction"] as string))).toBe(S6.withMemo.buildWireSha256);
    expect(Object.keys(p.payload).sort()).toEqual(S6.withMemo.payloadMembers);
    expect(p.payload["type"]).toBe("refund");
    expect(p.payload["channelConfig"]).toEqual(V.ES4.config);
    expect(p.payload["voucher"]).toEqual(cp.payload["voucher"]);
    const wire = b64(p.payload["transaction"] as string);
    expect(wire[0]).toBe(2);
    expect(rowsOf(Array.from(wire.subarray(1, 65)), "the wire's first signature slot, the fee payer's, bytes 1 to 64", { exact: 64 }).every((b) => b === 0)).toBe(true);
    expect(hex(wire.subarray(65, 129))).toBe(hex(sig));
    expect(hex(wire.subarray(129))).toBe(hex(req.message));
    expect(batchSvm.channel.kind(p)).toBe(S6.withMemo.expectKind);
    expect(await batchSvm.channel.ref(p)).toEqual(V.ES4.expectRef);
    expect(u.complete([base58.encode(sig)])).toEqual(refused("svm/input-malformed"));

    const v = await within(withoutMemo, { recentBlockhash: V.fixed.svm.blockhash });
    if ("refused" in v) throw new Error(v.code);
    const wr = v.requests[0]!;
    if (wr.kind !== "solana-message") throw new Error(wr.kind);
    expect(sha256(wr.message)).toBe(S6.withoutMemo.buildMessageSha256);
    const d = decoded(wr.message);
    expect(d.feePayer).toBe(V.fixed.svm.feePayer);
    expect(d.blockhash).toBe(V.fixed.svm.blockhash);
    expect(d.instructions).toEqual(S6.withoutMemo.instructions);
    const q = v.complete([base58.encode(ed25519.sign(wr.message, seed)), base58.encode(vs)]);
    if ("refused" in q) throw new Error(q.code);
    expect(sha256(b64(q.payload["transaction"] as string))).toBe(S6.withoutMemo.buildWireSha256);

    expect(await within(withMemo, { refund: { amount: 5n } })).toEqual(refused(S6.refundWithAmount.expect));

    const lone = { ...withMemo, extra: { ...withMemo.extra, memo: S6.loneSurrogateMemo.memo } } as PaymentRequirements;
    expect((S6.loneSurrogateMemo.memo as string).isWellFormed()).toBe(false);
    expect(await within(lone, { recentBlockhash: V.fixed.svm.blockhash })).toEqual(refused(S6.loneSurrogateMemo.expect));
    // The cooperative refund writes no memo, so the same option builds its voucher.
    const coop = await within(lone);
    if ("refused" in coop) throw new Error(coop.code);
    expect(coop.requests.map((r) => r.kind)).toEqual(["ed25519-raw"]);
  });

  it("ES1: PDAs", () => {
    const pda = (salt: bigint) =>
      channelPda({ payer: S.payer, payee: S.feePayer, mint: S.mint, signer: S.payer, salt, openSlot: BigInt(S.openSlot) });
    expect(pda(42n)).toBe(V.ES1.channelPda);
    expect(pda(43n)).toBe(V.ES1.salt43);
    expect(findPda([new TextEncoder().encode("event_authority")], PAYMENT_CHANNELS)).toEqual({
      address: V.ES1.eventAuthority,
      bump: V.ES1.eventAuthorityBump,
    });
    expect(V.ES1.eventAuthority).not.toBe(V.ES1.wrongCurveTest);
  });

  // ES2's message and wire are solders' compilation, the account keys of each class in byte order. build's message is
  // held byte for byte to buildMessageSha256: @solana/kit's compilation of the same message, the steward SDK's order
  // (typescript/packages/mechanisms/svm/src/payment-channels/open.ts L501-516 at x402 751590a2).
  it("ES2 and ES3: the opening build, decompiled with its seller memo then binding memo (steward payment-channels/open.ts:464-467 at 751590a2), byte for byte as @solana/kit compiles it, and the voucher", async () => {
    expect(
      hex(openInstructionData({ salt: 42n, deposit: 100000n, gracePeriod: 3600, openSlot: BigInt(S.openSlot), recipient: S.payTo })),
    ).toBe(V.ES2.openInstructionData);
    const o: PaymentRequirements = S.option;
    const doc = unwrap(batchSvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o));
    expect(doc.accepts[0]).toEqual(V.ES4.accepted);
    expect(batchSvm.unplaced(doc.accepts[0]!)).toEqual(o);
    const u = unwrap(
      await batchSvm.build(
        {
          required: doc,
          accepted: doc.accepts[0]!,
          payer: S.payer,
          payerAuthorizer: S.payer,
          deposit: BigInt(S.deposit),
          salt: 42n,
          openSlot: BigInt(S.openSlot),
          tokenProgram: S.tokenProgram,
          recentBlockhash: S.blockhash,
        },
        H,
      ),
    );
    const [txReq, voucherReq] = u.requests;
    if (txReq?.kind !== "solana-message" || voucherReq?.kind !== "ed25519-raw") throw new Error("request kinds");
    expect(txReq.message.length).toBe(V.ES2.messageLength);
    const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const wire = b64(V.ES2.wireBase64);
    const wireMessage = wire.subarray(1 + 64 * wire[0]!);
    expect([wire.length, sha256(wire).slice(0, 8), wireMessage.length, sha256(wireMessage)]).toEqual([
      V.ES2.wireLength,
      V.ES2.wireSha256Prefix,
      V.ES2.messageLength,
      V.ES2.messageSha256,
    ]);
    const expected = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(wireMessage));
    const byKit = Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(expected)));
    expect(sha256(byKit)).toBe(V.ES2.buildMessageSha256);
    expect(sha256(txReq.message)).toBe(V.ES2.buildMessageSha256);
    const got = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(txReq.message));
    type Ix = { programAddress: string; accounts?: readonly { address: string; role: number }[]; data?: Uint8Array };
    const shape = (m: typeof got) =>
      (m.instructions as readonly Ix[]).map((ix) => ({
        program: ix.programAddress,
        accounts: (ix.accounts ?? []).map((a) => [
          a.address,
          isSignerRole(a.role as Parameters<typeof isSignerRole>[0]),
          isWritableRole(a.role as Parameters<typeof isWritableRole>[0]),
        ]),
        data: hex(ix.data ?? new Uint8Array()),
      }));
    expect(got.feePayer.address).toBe(expected.feePayer.address);
    expect(shape(got)).toEqual(shape(expected));
    expect(hex(voucherReq.message)).toBe(V.ES3.message);
    expect(hex(channelVoucherMessage(V.ES1.channelPda, 1000n, 0n))).toBe(V.ES3.message);
    const seed = fromHex(S.payerSeed);
    const vs = ed25519.sign(voucherReq.message, seed);
    expect(hex(vs).startsWith(V.ES3.signaturePrefix) && hex(vs).endsWith(V.ES3.signatureSuffix)).toBe(true);
    expect(ed25519.verify(vs, voucherReq.message, ed25519.getPublicKey(seed))).toBe(true);
    const payment = unwrap(u.complete([base58.encode(ed25519.sign(txReq.message, seed)), base58.encode(vs)]));
    expect(payment.payload["channelConfig"]).toEqual(V.ES4.config);
    expect(await batchSvm.bound(payment)).toBe(H);
    // The opening wire complete writes is held byte for byte to buildWireSha256, the Solana transaction format written by
    // hand in Python; here it is written again from @solana/kit's message: the count 2, the fee payer's empty slot, the
    // payer's signature, then the message.
    const byHand = Uint8Array.from([2, ...new Uint8Array(64), ...ed25519.sign(byKit, seed), ...byKit]);
    expect(sha256(byHand)).toBe(V.ES2.buildWireSha256);
    expect(sha256(b64((payment.payload["deposit"] as { transaction: string }).transaction))).toBe(V.ES2.buildWireSha256);
  });

  it("ES4: bound, the members, and the plants", async () => {
    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const deposit = (wire: string) => svmPayment({ type: "deposit", channelConfig: V.ES4.config, voucher, deposit: { amount: S.deposit, transaction: wire } });
    const opening = deposit(V.ES2.wireBase64);
    expect(await batchSvm.bound(opening)).toBe(V.ES4.expectBound);
    expect(batchSvm.channel.kind(opening)).toBe(V.ES4.expectKind);
    expect(await batchSvm.channel.ref(opening)).toEqual(V.ES4.expectRef);
    const ref = await svmReference(opening);
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref);
    expect(ref).toMatchObject({ payee: V.ES4.accepted.payTo });
    expect(batchSvm.channel.kind(deposit(V.ES4.topUpWireBase64))).toBe(V.ES4.expectTopUpKind);
    expect(await batchSvm.bound(deposit(V.ES4.topUpWireBase64))).toEqual(refused("x402/not-an-opening"));
    const close = svmPayment({ type: "refund", channelConfig: V.ES4.config, transaction: V.ES4.closeWireBase64 });
    expect(batchSvm.channel.kind(close)).toBe(V.ES4.expectCloseKind);
    expect(await batchSvm.channel.ref(close)).toEqual(V.ES4.expectRef);
    expect(await batchSvm.channel.boundWithin(opening)).toEqual(refused(V.ES4.expectBoundWithin));
    expect(await batchSvm.bound(deposit(V.ES4.plantNonce.wireBase64))).toEqual(refused(V.ES4.plantNonce.expect));
    const salt43 = svmPayment({ type: "voucher", channelConfig: { ...V.ES4.config, salt: "43" }, voucher });
    expect(await batchSvm.channel.ref(salt43)).toEqual(refused(V.ES4.plantSalt43.expect));
  });

  it("ES2's opening made durable: a sysvar from a lookup table is bound and recorded; a nonce account from one is refused", async () => {
    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const deposit = (wire: string) => svmPayment({ type: "deposit", channelConfig: V.ES4.config, voucher, deposit: { amount: S.deposit, transaction: wire } });
    const sysvar = durableWire(V.ES2.wireBase64, [DURABLE.sysvar]);
    expect(sysvar.instruction0Accounts[0]).toBeLessThan(sysvar.staticKeys);
    expect(sysvar.instruction0Accounts[1]).toBeGreaterThanOrEqual(sysvar.staticKeys);
    expect(await batchSvm.bound(deposit(sysvar.wireBase64))).toBe(V.ES4.expectBound);
    expect(await svmReference(deposit(sysvar.wireBase64))).toMatchObject({
      network: V.ES4.accepted.network,
      digest: sysvar.digest,
      nonce: { account: DURABLE.nonceAccount, value: DURABLE.value },
    });
    const both = durableWire(V.ES2.wireBase64, [DURABLE.nonceAccount, DURABLE.sysvar]);
    expect(both.instruction0Accounts[0]).toBeGreaterThanOrEqual(both.staticKeys);
    expect(await batchSvm.bound(deposit(both.wireBase64))).toEqual(refused("svm/nonce-account-not-static"));
    expect(await svmReference(deposit(both.wireBase64))).toEqual(refused("svm/nonce-account-not-static"));
  });

  it("ES8: the opening's memos, exactly one binding memo and one other, read by bound and recover (x402 751590a2, scheme_batch_settlement_svm.md L1320-1325, L1346-1348; steward test/unit/batch.receiverAuthorizer.test.ts)", async () => {
    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const ref = { network: V.ES5.network, tx: V.ES5.txid, option: S.option as PaymentRequirements };
    expect(V.ES8.rows.length).toBe(4);
    for (const row of rowsOf(V.ES8.rows, "x402-batch-settlement.json ES8.rows", { exact: 4 })) {
      const opening = svmPayment({ type: "deposit", channelConfig: V.ES4.config, voucher, deposit: { amount: S.deposit, transaction: row.wireBase64 } });
      const expected = row.expect.startsWith("0x") ? row.expect : refused(row.expect);
      expect(await batchSvm.bound(opening), row.case).toEqual(expected);
      const recovered = await batchSvm.recover(ref, svmReaderFor("finalized", landed(b64(row.wireBase64)), V.ES5.txid));
      expect(recovered, row.case).toEqual(expected);
    }
  });

  it("the root pairingOf: a Solana option names extra.receiverAuthorizer and client voucher signing (x402 751590a2, scheme_batch_settlement_svm.md L244-246)", () => {
    const o: PaymentRequirements = S.option;
    const extra = o.extra!;
    const { receiverAuthorizer: _ra, ...noAuthorizer } = extra;
    expect(pairingOf(o)).toBe("x402/batch-settlement/solana");
    expect(pairingOf({ ...o, extra: { ...extra, voucherSigner: "client" } })).toBe("x402/batch-settlement/solana");
    expect(pairingOf({ ...o, extra: noAuthorizer })).toBeUndefined();
    expect(pairingOf({ ...o, extra: { ...extra, receiverAuthorizer: "not-a-key" } })).toBeUndefined();
    expect(pairingOf({ ...o, extra: { ...extra, voucherSigner: "server", operator: S.receiverAuthorizer } })).toBeUndefined();
  });

  it("ES9: withdrawDelay is compared with a maxTimeoutSeconds that is a number, and never with a converted one", () => {
    const rows = rowsOf(
      V.ES9.rows as { maxTimeoutSeconds?: unknown; expectPairing: string | null; expectAdvertise: string | null }[],
      "x402-batch-settlement.json ES9.rows",
      { exact: 9 },
    );
    expect(rows.length).toBe(9);
    const { maxTimeoutSeconds: _, ...bare } = S.option as PaymentRequirements;
    for (const row of rows) {
      const given = "maxTimeoutSeconds" in row;
      const o = (given ? { ...bare, maxTimeoutSeconds: row.maxTimeoutSeconds } : bare) as PaymentRequirements;
      const label = given ? JSON.stringify(row.maxTimeoutSeconds) : "absent";
      expect(o.extra!["withdrawDelay"], label).toBe(3600);
      expect(pairingOf(o) ?? null, label).toBe(row.expectPairing);
      const doc = batchSvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o);
      expect("refused" in doc ? (doc as Refusal).code : null, label).toBe(row.expectAdvertise);
    }
  });

  // Solana's commitment levels: a block at `confirmed` has a supermajority's votes but is not finalized, and a block
  // that is not finalized can be replaced. An opening that landed with an error is svm/err once the read at `finalized`
  // holds it, and svm/not-final, a read to repeat, when only the read at `confirmed` does (docs/reference/refusals.md).
  it("ES5: recover of an opening that landed with an error is svm/err at finalized, and svm/not-final at confirmed only", async () => {
    const wire = b64(V.ES5.landedWireBase64);
    const ref = { network: V.ES5.network, tx: V.ES5.txid, option: S.option as PaymentRequirements };
    const atFinalized = svmReaderFor("finalized", landed(wire, V.ES5.landedErr), V.ES5.txid);
    expect(await batchSvm.recover(ref, atFinalized)).toEqual(refused("svm/err"));
    const atConfirmed: SvmReader = {
      ...atFinalized,
      transaction: async (sig, commitment) => (commitment === "finalized" ? { notFound: true } : atFinalized.transaction(sig, commitment)),
    };
    expect(await batchSvm.recover(ref, atConfirmed)).toEqual(refused("svm/not-final"));
  });

  // A transaction the chain executed is a well-formed one within Solana's 1232-byte packet (PACKET_DATA_SIZE), so a
  // landed wire that does not decode, here one byte short of ES5's, is the reader's answer out of its documented form.
  it("ES5: recover of a landed wire that does not decode is svm/unreadable", async () => {
    const wire = b64(V.ES5.landedWireBase64);
    const ref = { network: V.ES5.network, tx: V.ES5.txid, option: S.option as PaymentRequirements };
    const short = svmReaderFor("finalized", landed(wire.subarray(0, wire.length - 1)), V.ES5.txid);
    expect(await batchSvm.recover(ref, short)).toEqual(refused("svm/unreadable"));
  });
});

// A decimal string is read by its value: the EVM deposit amount, validBefore and the Solana channel salt each go into
// the transfer digest, settleBy and the PDA seeds as the number, so a leading zero changes nothing. The expected values
// are the file's: EB6's H and channel, EB7's transfer digest, ES4's H and channel, and ES1's PDA.
describe("x402-batch-settlement.json: a decimal with a leading zero", () => {
  it("an EVM deposit amount 0100000, or 100000 written in 40 digits, and validBefore 01790003600 give EB6's H and channel and EB7's digest; a Solana salt 042 gives ES4's H and ES1's PDA", async () => {
    const { payment } = await evmOpening();
    const p = payment.payload as Record<string, any>;
    const auth = p["deposit"].authorization.erc3009Authorization;
    expect([p["deposit"].amount, auth.validBefore]).toEqual([E.deposit, E.validBefore]);
    const padded = {
      ...payment,
      payload: {
        ...p,
        deposit: { amount: `0${E.deposit}`, authorization: { erc3009Authorization: { ...auth, validBefore: `0${E.validBefore}` } } },
      },
    };
    expect(await batchEvm.bound(padded)).toBe(V.EB6.expectBound);
    expect(await batchEvm.channel.ref(padded)).toEqual(V.EB6.expectRef);
    const ref = unwrap(await evmReference(padded));
    expect([ref.amount, ref.settleBy]).toEqual([E.deposit, E.validBefore]);
    expect(ref).toEqual(unwrap(await evmReference(payment)));
    const wide = { ...payment, payload: { ...p, deposit: { ...p["deposit"], amount: E.deposit.padStart(40, "0") } } };
    expect(await batchEvm.bound(wide)).toBe(V.EB6.expectBound);
    expect(unwrap(await evmReference(wide))).toEqual(unwrap(await evmReference(payment)));

    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const opening = (salt: string) =>
      svmPayment({ type: "deposit", channelConfig: { ...V.ES4.config, salt }, voucher, deposit: { amount: S.deposit, transaction: V.ES2.wireBase64 } });
    expect(V.ES4.config.salt).toBe("42");
    expect(V.ES4.expectRef.channel).toBe(V.ES1.channelPda);
    expect(await batchSvm.bound(opening("042"))).toBe(V.ES4.expectBound);
    expect(await batchSvm.channel.ref(opening("042"))).toEqual(V.ES4.expectRef);
    expect(await svmReference(opening("042"))).toEqual(await svmReference(opening("42")));
  });
});

describe("x402-batch-settlement.json: Cloudflare", () => {
  it("EC1: bound, and a payload without extensions", async () => {
    expect(JSON.stringify(V.EC1.payload).length).toBe(V.EC1.payloadLength);
    expect(pairingOf(V.EC1.payload.accepted)).toBe(V.EC1.expectPairing);
    expect(await batchCloudflare.bound(V.EC1.payload)).toBe(V.EC1.expectBound);
    const { extensions: _, ...bare } = V.EC1.payload;
    expect(await batchCloudflare.bound(bare)).toEqual(refused(V.EC1.withoutExtensions));
    const required: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [V.EC1.payload.accepted] };
    const doc = unwrap(batchCloudflare.advertise(required, H, V.fixed.link, V.EC1.payload.accepted));
    const built = unwrap(await batchCloudflare.build({ required: doc, accepted: doc.accepts[0]! }, H));
    expect(built.payload).toEqual(V.EC1.payload.payload);
    // EC1.payload is the Cloudflare scheme's payment written by hand (its case); build's is the same members in the same
    // order, its extensions the document's, held whole as JSON text.
    const byHand = { x402Version: 2, payload: { amount: V.EC1.payload.accepted.amount, asset: V.EC1.payload.accepted.asset }, accepted: V.EC1.payload.accepted, extensions: V.EC1.payload.extensions };
    expect(JSON.stringify(V.EC1.payload)).toBe(JSON.stringify(byHand));
    expect(JSON.stringify(built)).toBe(JSON.stringify({ ...V.EC1.payload, extensions: doc.extensions }));
    expect(await batchCloudflare.bound(built)).toBe(H);
  });
});

describe("the x402-batch-settlement entry point", () => {
  it("exports no pairingOf of its own: the root pairingOf names the three pairings", () => {
    expect("pairingOf" in batchSettlement).toBe(false);
  });
});

describe("x402-batch-settlement.json: the agreedRefusals rows that carry their input", () => {
  type Row = {
    case: string;
    pairing?: string;
    call?: "build" | "buildWithin";
    calls?: ("bound" | "reference" | "channel.ref" | "channel.boundWithin" | "channel.kind" | "buildWithin")[];
    choice?: unknown;
    h?: unknown;
    depositAmount?: string;
    validBeforeOrDeadline?: string;
    configMembers?: Record<string, unknown>[];
    refundAmounts?: unknown[];
    zeroMembers?: ("from" | "payTo" | "asset")[];
    payloadTypes?: unknown[];
    depositTransactions?: (string | null)[];
    expect: string;
  };
  const rows = rowsOf(V.agreedRefusals.rows as Row[], "x402-batch-settlement.json agreedRefusals.rows", {
    keep: ["the rows that name their pairing and what they call", (r) => r.pairing !== undefined],
    leave: [
      "the rows that carry only case and expect: the agreedRefusals runner below runs them by their case, and the EB3 authSalt test above runs the authSalt row",
      (r) => Object.keys(r).every((k) => k === "case" || k === "expect"),
    ],
  });
  const pairings = { "x402/batch-settlement/eip155": batchEvm, "x402/batch-settlement/solana": batchSvm, "x402/batch-settlement/cloudflare": batchCloudflare } as const;
  /** The members a row carries its input in. Each row carries exactly one, and one test below runs the rows of each. */
  const INPUTS = [
    "choice",
    "h",
    "depositAmount",
    "validBeforeOrDeadline",
    "configMembers",
    "refundAmounts",
    "zeroMembers",
    "payloadTypes",
    "depositTransactions",
  ] as const;
  const inputOf = (r: Row) => INPUTS.filter((k) => k in r);
  const carrying = (input: (typeof INPUTS)[number], exact: number, pairing?: string) => {
    const kept = (r: Row) => inputOf(r)[0] === input && (pairing === undefined || r.pairing === pairing);
    return rowsOf(rows, "x402-batch-settlement.json agreedRefusals.rows that name their pairing and what they call", {
      exact,
      keep: [`the rows with ${input}${pairing === undefined ? "" : ` for ${pairing}`}`, kept],
      leave: ["the rows with another input or pairing, which another test in this block runs", (r) => !kept(r)],
    });
  };

  it("each row carries its input in exactly one member", () => {
    for (const r of rows) expect(inputOf(r), r.case).toHaveLength(1);
    expect(rows.filter((r) => "configMembers" in r).map((r) => r.pairing)).toEqual([
      "x402/batch-settlement/eip155",
      "x402/batch-settlement/solana",
      "x402/batch-settlement/solana",
    ]);
  });

  /** EB2 and EB3's opening, with its ERC-3009 and with a Permit2 deposit authorization. */
  const openings = async () => [
    ["eip3009", (await evmOpening()).payment],
    ["permit2", (await evmOpening("permit2")).payment],
  ] as const;
  /** The channel id of an EVM channel configuration on Base Sepolia, by viem's EIP-712 typed-data hash. */
  const viemChannelId = (config: Record<string, unknown>) =>
    hashTypedData({
      domain: { name: "x402 Batch Settlement", version: "1", chainId: 84532, verifyingContract: "0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003" },
      types: {
        ChannelConfig: [
          { name: "payer", type: "address" },
          { name: "payerAuthorizer", type: "address" },
          { name: "receiver", type: "address" },
          { name: "receiverAuthorizer", type: "address" },
          { name: "token", type: "address" },
          { name: "withdrawDelay", type: "uint40" },
          { name: "salt", type: "bytes32" },
        ],
      },
      primaryType: "ChannelConfig",
      message: config as never,
    });

  it("each pairing's build, and the EVM and SVM buildWithin, refuse a null choice and a string choice", async () => {
    const choices = carrying("choice", 10);
    expect(choices.map((r) => `${r.pairing} ${r.call} ${String(r.choice)}`)).toEqual([
      "x402/batch-settlement/eip155 build null",
      "x402/batch-settlement/eip155 build x",
      "x402/batch-settlement/eip155 buildWithin null",
      "x402/batch-settlement/eip155 buildWithin x",
      "x402/batch-settlement/solana build null",
      "x402/batch-settlement/solana build x",
      "x402/batch-settlement/solana buildWithin null",
      "x402/batch-settlement/solana buildWithin x",
      "x402/batch-settlement/cloudflare build null",
      "x402/batch-settlement/cloudflare build x",
    ]);
    for (const r of choices) {
      const b = pairings[r.pairing as keyof typeof pairings] as unknown as Record<string, (c: unknown, h: AtrHash) => Promise<unknown>>;
      expect(await b[r.call!]!(r.choice, H), r.case).toEqual(refused(r.expect));
    }
  });

  it("the Solana build refuses ES2's choice with an h that is not a hash", async () => {
    const hs = carrying("h", 3);
    expect(hs.map((r) => r.h)).toEqual(["abc", `0X${H.slice(2)}`, null]);
    const o: PaymentRequirements = S.option;
    const doc = unwrap(batchSvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o));
    const choice = {
      required: doc,
      accepted: doc.accepts[0]!,
      payer: S.payer,
      payerAuthorizer: S.payer,
      deposit: BigInt(S.deposit),
      salt: 42n,
      openSlot: BigInt(S.openSlot),
      tokenProgram: S.tokenProgram,
      recentBlockhash: S.blockhash,
    };
    expect("refused" in (await batchSvm.build(choice, H))).toBe(false);
    for (const r of hs) expect(await batchSvm.build(choice, r.h as AtrHash), r.case).toEqual(refused(r.expect));
  });

  // The channel contract's deposit takes its amount as a uint128 and refuses 0 (x402-foundation/x402 751590a2,
  // contracts/evm/src/x402BatchSettlement.sol L202 and L213), so 1 and 2^128 - 1, the least and the largest, are read.
  // The reference's transfer digest for each is node:crypto's SHA-256 over the payer, the deposit's recipient and that
  // amount as a 32-byte word: the ERC-3009 collector, or the channel contract for Permit2, at the addresses the scheme
  // gives (scheme_batch_settlement_evm.md L684-686 at the same commit).
  it("the EVM bound and reference refuse EB2 and EB3's opening whose deposit amount is 2^128 or 0, and read 1 and 2^128 - 1", async () => {
    const amounts = carrying("depositAmount", 2);
    expect(amounts.map((r) => [r.pairing, r.calls, BigInt(r.depositAmount!)])).toEqual([
      ["x402/batch-settlement/eip155", ["bound", "reference"], 2n ** 128n],
      ["x402/batch-settlement/eip155", ["bound", "reference"], 0n],
    ]);
    const word = (v: bigint): Uint8Array => fromHex(v.toString(16).padStart(64, "0"));
    const recipients = [
      [undefined, "0x4020806089470a89826cB9fB1f4059150b550004"],
      ["permit2", "0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003"],
    ] as const;
    for (const [method, to] of recipients) {
      const { payment } = await evmOpening(method);
      const p = payment.payload as Record<string, any>;
      const withAmount = (amount: string) => ({ ...payment, payload: { ...p, deposit: { ...p["deposit"], amount } } });
      const form = method ?? "eip3009";
      for (const r of amounts) {
        const b = pairings[r.pairing as keyof typeof pairings] as unknown as Record<string, (p: unknown) => Promise<unknown>>;
        for (const call of r.calls!) {
          expect(await b[call]!(withAmount(r.depositAmount!)), `${form} ${call} ${r.depositAmount}`).toEqual(refused(r.expect));
        }
      }
      for (const amount of [1n, 2n ** 128n - 1n]) {
        expect(await batchEvm.bound(withAmount(amount.toString())), `${form} ${amount}`).toBe(H);
        const ref = unwrap(await evmReference(withAmount(amount.toString())));
        expect(ref.amount, `${form} ${amount}`).toBe(amount.toString());
      }
    }
  });

  // The deposit collectors decode the ERC-3009 validBefore and the Permit2 deadline as uint256 (x402-foundation/x402
  // 751590a2, contracts/evm/src/periphery/ERC3009DepositCollector.sol L41-42 and Permit2DepositCollector.sol L83-84), so
  // 2^256 - 1, the largest, is read, and the reference's settleBy carries it in decimal.
  it("the EVM bound and reference refuse EB2 and EB3's opening whose validBefore or deadline is 2^256, and read 2^256 - 1", async () => {
    const bounds = carrying("validBeforeOrDeadline", 1);
    expect(bounds.map((r) => [r.pairing, r.calls, BigInt(r.validBeforeOrDeadline!)])).toEqual([
      ["x402/batch-settlement/eip155", ["bound", "reference"], 2n ** 256n],
    ]);
    const largest = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
    expect(BigInt(largest)).toBe(2n ** 256n - 1n);
    const reads: Record<string, (p: unknown) => Promise<unknown>> = { bound: batchEvm.bound, reference: evmReference };
    for (const [form, payment] of await openings()) {
      const p = payment.payload as Record<string, any>;
      const a = p["deposit"].authorization;
      const withBound = (v: string) => {
        const authorization =
          form === "eip3009"
            ? { erc3009Authorization: { ...a.erc3009Authorization, validBefore: v } }
            : { permit2Authorization: { ...a.permit2Authorization, deadline: v } };
        return { ...payment, payload: { ...p, deposit: { ...p["deposit"], authorization } } };
      };
      for (const r of bounds) {
        for (const call of r.calls!) expect(await reads[call]!(withBound(r.validBeforeOrDeadline!)), `${form} ${call}`).toEqual(refused(r.expect));
      }
      expect(await batchEvm.bound(withBound(largest)), form).toBe(H);
      expect(unwrap(await evmReference(withBound(largest))).settleBy, form).toBe(largest);
    }
  });

  // The channel contract's deposit reverts InvalidChannel on a configuration whose payer, receiver, receiverAuthorizer
  // or token is the zero address, and WithdrawDelayOutOfRange on a withdrawDelay outside 900 to 2592000
  // (x402-foundation/x402 751590a2, contracts/evm/src/x402BatchSettlement.sol L85-86 and L206-212). It takes a zero
  // payerAuthorizer: the payer then signs the vouchers (L530-538; scheme_batch_settlement_evm.md L21 at the same commit).
  // Each configuration's voucher carries its channel id, viem's typed-data hash of it, so only its form decides.
  it("the EVM bound, reference, channel.ref, channel.boundWithin and buildWithin refuse a channelConfig the channel contract's deposit refuses, and read its edges", async () => {
    const configs = carrying("configMembers", 1, "x402/batch-settlement/eip155");
    const ZERO = "0x0000000000000000000000000000000000000000";
    expect(configs.map((r) => [r.calls, r.configMembers])).toEqual([
      [
        ["bound", "reference", "channel.ref", "channel.boundWithin", "buildWithin"],
        [{ payer: ZERO }, { receiver: ZERO }, { receiverAuthorizer: ZERO }, { token: ZERO }, { withdrawDelay: 899 }, { withdrawDelay: 2592001 }],
      ],
    ]);
    const doc = evmDoc();
    for (const [form, payment] of await openings()) {
      const p = payment.payload as Record<string, any>;
      const withConfig = (members: Record<string, unknown>) => {
        const config = { ...p["channelConfig"], ...members };
        const payment2 = { ...payment, payload: { ...p, channelConfig: config, voucher: { ...p["voucher"], channelId: viemChannelId(config) } } };
        const runs: Record<string, () => Promise<unknown>> = {
          bound: () => batchEvm.bound(payment2),
          reference: () => evmReference(payment2),
          "channel.ref": () => batchEvm.channel.ref(payment2),
          "channel.boundWithin": () => batchEvm.channel.boundWithin(payment2),
          buildWithin: () =>
            batchEvm.buildWithin({ required: doc, accepted: doc.accepts[0]!, channelConfig: config, maxClaimableAmount: BigInt(V.EB2.maxClaimableAmount) }, H),
        };
        return { config, runs };
      };
      for (const r of configs) {
        for (const members of r.configMembers!) {
          const { runs } = withConfig(members);
          for (const call of r.calls!) expect(await runs[call]!(), `${form} ${call} ${JSON.stringify(members)}`).toEqual(refused(r.expect));
        }
      }
      for (const members of [{ withdrawDelay: 900 }, { withdrawDelay: 2592000 }, { payerAuthorizer: ZERO }]) {
        const { config, runs } = withConfig(members);
        const label = `${form} ${JSON.stringify(members)}`;
        const id = viemChannelId(config).toLowerCase();
        expect(await runs["bound"]!(), label).toBe(H);
        expect((unwrap(await runs["reference"]!()) as { channel: string }).channel, label).toBe(id);
        expect(await runs["channel.ref"]!(), label).toEqual({ network: "eip155:84532", channel: id });
        expect(await runs["channel.boundWithin"]!(), label).toBe(H);
        expect("refused" in (unwrap(await runs["buildWithin"]!()) as object), label).toBe(false);
      }
    }
  });

  // The payment-channels program's open refuses a grace_period of 0 (GracePeriodMustBeNonZero) and takes it as a u32,
  // and refuses an authorized signer that is not on the Ed25519 curve (InvalidAuthorizedSigner)
  // (solana-foundation/payment-channels 0c07d5751c8972abf6a219570a3f39a72f46f879, the revision x402 751590a2 pins,
  // program/payment_channels/src/instructions/open.rs L85, L116, L267-269 and L271-273). channelConfig.withdrawDelay is
  // that grace_period and channelConfig.payerAuthorizer that signer (scheme_batch_settlement_svm.md L326 and L331 at x402
  // 751590a2). So the delays 1 and 2^32 - 1 are read, and ES10's y = 2 bytes, which ES10 gives as no point, and ES1's
  // channel PDA are refused as the payer authorizer. The delay is no seed of the channel PDA, so each delay's channel is
  // ES1's.
  it("the Solana bound, reference, channel.ref and buildWithin refuse a withdrawDelay of 0 or 2^32 and a payerAuthorizer off the curve, and read the delays 1 and 2^32 - 1", async () => {
    const configs = carrying("configMembers", 2, "x402/batch-settlement/solana");
    const calls = ["bound", "reference", "channel.ref", "buildWithin"];
    const y2 = (V.ES10.rows as { case: string; bytesHex: string; point: boolean }[]).find((r) => r.case === "y = 2")!;
    expect(y2.point).toBe(false);
    const offCurve = base58.encode(fromHex(y2.bytesHex));
    expect(configs.map((r) => [r.calls, r.configMembers])).toEqual([
      [calls, [{ withdrawDelay: 0 }, { withdrawDelay: 2 ** 32 }]],
      [calls, [{ payerAuthorizer: offCurve }, { payerAuthorizer: V.ES1.channelPda }]],
    ]);
    const accepted = V.ES4.accepted as PaymentRequirements;
    const required: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [accepted] };
    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const runsFor = (members: Record<string, unknown>): Record<string, () => Promise<unknown>> => {
      const config = { ...V.ES4.config, ...members };
      const opening = svmPayment({ type: "deposit", channelConfig: config, voucher, deposit: { amount: S.deposit, transaction: V.ES2.wireBase64 } });
      return {
        bound: () => batchSvm.bound(opening),
        reference: () => svmReference(opening),
        "channel.ref": () => batchSvm.channel.ref(opening),
        buildWithin: () => batchSvm.buildWithin({ required, accepted, channelConfig: config, maxClaimableAmount: 1000n }, H),
      };
    };
    for (const r of configs) {
      for (const members of r.configMembers!) {
        const runs = runsFor(members);
        for (const call of r.calls!) expect(await runs[call]!(), `${call} ${JSON.stringify(members)}`).toEqual(refused(r.expect));
      }
    }
    const asGiven = unwrap(await runsFor({})["reference"]!());
    for (const withdrawDelay of [1, 2 ** 32 - 1]) {
      const runs = runsFor({ withdrawDelay });
      expect(await runs["bound"]!(), String(withdrawDelay)).toBe(H);
      expect(await runs["reference"]!(), String(withdrawDelay)).toEqual(asGiven);
      expect(await runs["channel.ref"]!(), String(withdrawDelay)).toEqual(V.ES4.expectRef);
      expect("refused" in (unwrap(await runs["buildWithin"]!()) as object), String(withdrawDelay)).toBe(false);
    }
  });

  // The channel contract's refund and refundWithSignature take the amount as a uint128 and revert ZeroRefund on 0
  // (x402-foundation/x402 751590a2, contracts/evm/src/x402BatchSettlement.sol L399, L418 and L555), and the facilitator
  // refuses an amount that is non-numeric or non-positive (scheme_batch_settlement_evm.md L641). A refund that names no
  // amount is a full refund (L194 there), the close.
  it("the EVM channel.kind and channel.ref refuse a refund whose amount is 0, 2^128, not decimal or null, and read 1 and 2^128 - 1 as within", async () => {
    const amounts = carrying("refundAmounts", 2);
    const listed = ["0", (2n ** 128n).toString(), "1e3", null];
    expect(amounts.map((r) => [r.pairing, r.calls, r.refundAmounts])).toEqual([
      ["x402/batch-settlement/eip155", ["channel.kind"], listed],
      ["x402/batch-settlement/eip155", ["channel.ref"], listed],
    ]);
    const { payment } = await evmOpening();
    const p = payment.payload as Record<string, any>;
    const refund = (amount?: unknown): Payment =>
      ({ ...payment, payload: { type: "refund", channelConfig: p["channelConfig"], voucher: p["voucher"], ...(amount === undefined ? {} : { amount }) } }) as Payment;
    const calls: Record<string, (p: Payment) => unknown> = {
      "channel.kind": (q) => batchEvm.channel.kind(q),
      "channel.ref": (q) => batchEvm.channel.ref(q),
    };
    for (const r of amounts) {
      for (const amount of r.refundAmounts!) {
        for (const call of r.calls!) expect(await calls[call]!(refund(amount)), `${call} ${String(amount)}`).toEqual(refused(r.expect));
      }
    }
    expect(batchEvm.channel.kind(refund())).toBe("close");
    for (const amount of ["1", (2n ** 128n - 1n).toString()]) expect(batchEvm.channel.kind(refund(amount)), amount).toBe("within");
    // The channel the refunds name, which channel.ref reads once channel.kind takes the refund.
    const channel = await batchEvm.channel.ref(payment);
    expect(channel).toHaveProperty("channel");
    for (const amount of [undefined, "1", (2n ** 128n - 1n).toString()]) expect(await batchEvm.channel.ref(refund(amount)), String(amount)).toEqual(channel);
  });

  // channel.ref refuses a payment channel.kind refuses, with channel.kind's code, as every channel.ref does: a payload
  // type the scheme does not define, and on Solana a deposit whose transaction is absent or is not a transaction.
  it("channel.kind and channel.ref refuse a payload type the scheme does not define, and a Solana deposit without a transaction", async () => {
    const types = carrying("payloadTypes", 2);
    const transactions = carrying("depositTransactions", 1);
    expect([...types, ...transactions].map((r) => [r.pairing, r.calls])).toEqual([
      ["x402/batch-settlement/eip155", ["channel.kind", "channel.ref"]],
      ["x402/batch-settlement/solana", ["channel.kind", "channel.ref"]],
      ["x402/batch-settlement/solana", ["channel.kind", "channel.ref"]],
    ]);
    const evm = (await evmOpening()).payment;
    const voucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
    const svmDeposit = (transaction?: string) =>
      svmPayment({ type: "deposit", channelConfig: V.ES4.config, voucher, deposit: { amount: S.deposit, ...(transaction === undefined ? {} : { transaction }) } });
    const svm = svmDeposit(V.ES2.wireBase64);
    const members = { "x402/batch-settlement/eip155": [batchEvm, evm], "x402/batch-settlement/solana": [batchSvm, svm] } as const;
    const answers = async (r: Row, payment: Payment) => {
      const [pairing] = members[r.pairing as keyof typeof members];
      const call = { "channel.kind": () => pairing.channel.kind(payment), "channel.ref": () => pairing.channel.ref(payment) } as Record<string, () => unknown>;
      return Promise.all(r.calls!.map((c) => call[c]!()));
    };
    for (const r of types) {
      const [pairing, opening] = members[r.pairing as keyof typeof members];
      expect(pairing.channel.kind(opening)).toBe("open");
      expect(await pairing.channel.ref(opening)).toHaveProperty("channel");
      for (const type of r.payloadTypes!) {
        const payment = { ...opening, payload: { ...opening.payload, type } } as Payment;
        expect(await answers(r, payment), String(type)).toEqual(r.calls!.map(() => refused(r.expect)));
      }
    }
    for (const r of transactions) {
      for (const transaction of r.depositTransactions!) {
        expect(await answers(r, svmDeposit(transaction ?? undefined)), String(transaction)).toEqual(r.calls!.map(() => refused(r.expect)));
      }
    }
  });

  it("the EVM build refuses a from, or an option's payTo or asset, that is the zero address, and builds with a zero payerAuthorizer; the filter refuses such an option at advertise and read too", async () => {
    const zeros = carrying("zeroMembers", 1);
    expect(zeros.map((r) => [r.pairing, r.call, r.zeroMembers])).toEqual([["x402/batch-settlement/eip155", "build", ["from", "payTo", "asset"]]]);
    const ZERO = "0x0000000000000000000000000000000000000000";
    const placed = unwrap(batchEvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [E.option] }, H, V.fixed.link, E.option));
    const choiceWith = (option: PaymentRequirements, inChoice: Record<string, unknown>) => {
      const base = { required: { ...placed, accepts: [option] }, accepted: option, from: E.payer, now: E.now, payerAuthorizer: E.payerAuthorizer, deposit: BigInt(E.deposit), authSalt: E.authSalt };
      return { ...base, ...inChoice };
    };
    for (const r of zeros) {
      for (const member of r.zeroMembers!) {
        const option: PaymentRequirements = member === "from" ? E.option : { ...E.option, [member]: ZERO };
        const choice = choiceWith(option, member === "from" ? { from: ZERO } : {});
        expect(await batchEvm.build(choice, H), member).toEqual(refused(r.expect));
        if (member === "from") continue;
        expect(batchEvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [option] }, H, V.fixed.link, option), member).toEqual(refused(r.expect));
        expect(batchEvm.read(choice.required), member).toEqual(refused("x402/no-payable-option"));
      }
    }
    expect("refused" in (await batchEvm.build(choiceWith(E.option, { payerAuthorizer: ZERO }), H))).toBe(false);
  });
});

// The rule a PDA candidate meets (findPda's isPoint): ed25519.Point.fromBytes(bytes, true), decompression only. The
// rows' point values are Python's integer arithmetic; noble, the decoder findPda calls, agrees on each.
describe("x402-batch-settlement.json ES10: the Ed25519 point rule", () => {
  for (const r of rowsOf(V.ES10.rows as { case: string; bytesHex: string; point: boolean }[], "x402-batch-settlement.json ES10.rows")) {
    it(`${r.case}: ${r.point ? "a point" : "not a point"}`, () => {
      let point: boolean;
      try {
        ed25519.Point.fromBytes(fromHex(r.bytesHex), true);
        point = true;
      } catch {
        point = false;
      }
      expect(point).toBe(r.point);
    });
  }
});

describe("x402-batch-settlement.json EB9: the EVM within's refund", () => {
  for (const r of rowsOf(
    V.EB9.rows as { case: string; refund?: { amount?: string | null } | null; expect: Record<string, unknown> }[],
    "x402-batch-settlement.json EB9.rows",
  )) {
    it(r.case, async () => {
      const doc = evmDoc();
      const refund = r.refund === undefined || r.refund === null ? r.refund : {
        ...r.refund,
        ...(typeof r.refund.amount === "string" ? { amount: BigInt(r.refund.amount) } : {}),
      };
      const u = await batchEvm.buildWithin(
        {
          required: doc,
          accepted: doc.accepts[0]!,
          channelConfig: E.config,
          maxClaimableAmount: BigInt(V.EB2.maxClaimableAmount),
          ...(r.refund !== undefined ? { refund: refund as never } : {}),
        },
        H,
      );
      if ("refused" in u) {
        expect(u, r.case).toEqual(r.expect);
        return;
      }
      // buildWithin's voucher is EB2's: viem's EIP-712 digest of the typed data it writes is EB2.digest.
      expect(u.requests.map((q) => q.kind)).toEqual(["eip712"]);
      const [vr] = u.requests;
      expect(hashTypedData(forViem(vr!.kind === "eip712" ? vr!.typedData : undefined))).toBe(V.EB2.digest);
      const p = unwrap(u.complete([V.EB2.signature]));
      const payload = p.payload as { type: string; amount?: string; voucher: { signature: string } };
      expect(payload.voucher.signature).toBe(V.EB2.signature);
      expect({ type: payload.type, ...(payload.amount !== undefined ? { amount: payload.amount } : {}) }).toEqual(r.expect);
    });
  }
});

// The agreedRefusals rows that carry only case and expect, but the authSalt row: each case names its calls, and each
// call here is one of them, made with the file's fixed data, the EVM opening EB2 and EB3 sign, ES2's Solana opening and
// ES4's config, the EB7 and EB8 receipts and logs, and EC1's Cloudflare option.
describe("x402-batch-settlement.json agreedRefusals: the rows that carry only case and expect", () => {
  type Row = { case: string; pairing?: string; call?: string; choice?: unknown; h?: unknown; expect: string };
  const authSalt = (r: Row) => r.case.startsWith("EVM build with an authSalt");
  const rows = rowsOf(V.agreedRefusals.rows as Row[], "x402-batch-settlement.json agreedRefusals.rows", {
    keep: [
      "the rows that carry only case and expect, but the authSalt row",
      (r) => Object.keys(r).every((k) => k === "case" || k === "expect") && !authSalt(r),
    ],
    leave: [
      "the rows that name their pairing and what they call, which the tests of the rows that carry their input above run, and the authSalt row, which the EB3 authSalt test above runs",
      (r) => r.pairing !== undefined || authSalt(r),
    ],
  });
  const tx = ("0x" + "cd".repeat(32)) as Hex;
  const named = { network: "eip155:84532" as const, tx, option: E.option as PaymentRequirements };
  const svmDoc = (): PaymentRequired => {
    const o: PaymentRequirements = S.option;
    return unwrap(batchSvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o));
  };
  /** ES2's choice: the advertised Solana option with the svm payer as payer and payerAuthorizer, deposit, salt 42, openSlot, tokenProgram and blockhash. */
  const es2Choice = (doc: PaymentRequired = svmDoc()) => ({
    required: doc,
    accepted: doc.accepts[0]!,
    payer: S.payer as string,
    payerAuthorizer: S.payer as string,
    deposit: BigInt(S.deposit),
    salt: 42n,
    openSlot: BigInt(S.openSlot),
    tokenProgram: S.tokenProgram as string,
    recentBlockhash: S.blockhash as string,
  });
  const svmVoucher = { channelId: V.ES1.channelPda, maxClaimableAmount: "1000", expiresAt: 0, signature: "x" };
  /** ES2's opening as ES4 presents it, with `config` as its channelConfig. */
  const svmOpening = (config: unknown) =>
    svmPayment({ type: "deposit", channelConfig: config, voucher: svmVoucher, deposit: { amount: S.deposit, transaction: V.ES2.wireBase64 } });
  const svmVoucherPayment = (config: unknown) => svmPayment({ type: "voucher", channelConfig: config, voucher: svmVoucher });

  const cases: Record<string, () => Promise<unknown[]>> = {
    // The EVM bound and reference read the deposit amount: the reference's transfer digest holds it, and the channel
    // contract's deposit takes it as a uint128 and refuses 0 (x402BatchSettlement.sol L202 and L213 at x402 751590a2).
    // channel.ref reads no deposit, and the Solana pairing reads the opening's deposit from its transaction.
    "bound, reference or ref with a channelConfig member missing or malformed, or EVM bound or reference with a deposit amount that is not decimal, is 0, or is 2^128 or more": async () => {
      const { payment } = await evmOpening();
      const p = payment.payload as Record<string, any>;
      const { salt: _salt, ...evmNoSalt } = p["channelConfig"];
      const evmDelayText = { ...p["channelConfig"], withdrawDelay: String(p["channelConfig"].withdrawDelay) };
      const evmOpeningWith = (config: unknown) => ({ ...payment, payload: { ...p, channelConfig: config } });
      const evmVoucher = (config: unknown) => ({ ...payment, payload: { type: "voucher", channelConfig: config, voucher: p["voucher"] } });
      const notDecimal = { ...payment, payload: { ...p, deposit: { ...p["deposit"], amount: "1e5" } } };
      const pastU128 = { ...payment, payload: { ...p, deposit: { ...p["deposit"], amount: "9".repeat(39) } } };
      const zero = { ...payment, payload: { ...p, deposit: { ...p["deposit"], amount: "0" } } };
      const { payer: _payer, ...svmNoPayer } = V.ES4.config;
      const svmSaltText = { ...V.ES4.config, salt: "forty-two" };
      return [
        await batchEvm.bound(evmOpeningWith(evmNoSalt)),
        await batchEvm.bound(evmOpeningWith(evmDelayText)),
        await batchEvm.bound(notDecimal),
        await batchEvm.bound(pastU128),
        await batchEvm.bound(zero),
        await evmReference(evmOpeningWith(evmNoSalt)),
        await evmReference(evmOpeningWith(evmDelayText)),
        await evmReference(notDecimal),
        await evmReference(pastU128),
        await evmReference(zero),
        await batchEvm.channel.ref(evmVoucher(evmNoSalt)),
        await batchEvm.channel.ref(evmVoucher(evmDelayText)),
        await batchSvm.bound(svmOpening(svmNoPayer)),
        await batchSvm.bound(svmOpening(svmSaltText)),
        await svmReference(svmOpening(svmNoPayer)),
        await svmReference(svmOpening(svmSaltText)),
        await batchSvm.channel.ref(svmVoucherPayment(svmNoPayer)),
        await batchSvm.channel.ref(svmVoucherPayment(svmSaltText)),
      ];
    },
    // EB7's later deposit holds a Deposited log alone; its other-contract plant a transfer and a Deposited log
    // from another address; the last receipt holds EB8's ChannelCreated log from that other address.
    "recover when no ChannelCreated log from the channel contract is in the receipt": async () => {
      const other = V.EB7.plantOtherContract.receipt.logs[1].address as string;
      return [
        await batchEvm.recover(named, evmReaderFor(V.EB7.laterDeposit.receipt, undefined, undefined, tx)),
        await batchEvm.recover(named, evmReaderFor(V.EB7.plantOtherContract.receipt, undefined, undefined, tx)),
        await batchEvm.recover(named, evmReaderFor({ status: 1, blockNumber: "100", logs: [{ ...V.EB8.log, address: other }] }, undefined, undefined, tx)),
      ];
    },
    "recover when several are": async () => [
      await batchEvm.recover(named, evmReaderFor({ status: 1, blockNumber: "100", logs: [V.EB8.log, V.EB8.log] }, undefined, undefined, tx)),
      await batchEvm.recover(named, evmReaderFor({ status: 1, blockNumber: "100", logs: [V.EB8.log, V.EB8.word0Changed] }, undefined, undefined, tx)),
    ],
    // EB8's log data is seven words: payer, payerAuthorizer, receiver, receiverAuthorizer, token, withdrawDelay, salt.
    "batchChannelId or batchChannelCreated with a malformed config or data": async () => {
      const { salt: _salt, ...noSalt } = E.config;
      const data = V.EB8.log.data as string;
      const word = (i: number, w: string) => `0x${data.slice(2, 2 + 64 * i)}${w}${data.slice(2 + 64 * (i + 1))}`;
      return [
        batchChannelId(84532, { ...E.config, salt: "0x12" }),
        batchChannelId(84532, noSalt as never),
        batchChannelCreated({ ...V.EB8.log, data: data.slice(0, -2) }, 84532),
        batchChannelCreated({ ...V.EB8.log, data: word(0, "f".repeat(64)) }, 84532),
        batchChannelCreated({ ...V.EB8.log, data: word(5, "f".repeat(64)) }, 84532),
      ];
    },
    // The EVM completes, the opening's and buildWithin's.
    "EVM complete with a signature count other than the requests', or a signature that is not 0x hex": async () => {
      const { u } = await evmOpening();
      const doc = evmDoc();
      const within = unwrap(
        await batchEvm.buildWithin(
          { required: doc, accepted: doc.accepts[0]!, channelConfig: E.config, maxClaimableAmount: BigInt(V.EB2.maxClaimableAmount) },
          H,
        ),
      );
      const [s1, s2] = [V.EB3.signature as string, V.EB2.signature as string];
      return [
        u.complete([s1]),
        u.complete([s1, s2, s2]),
        u.complete([s1.slice(2), s2]),
        u.complete([s1, `0x${"zz".repeat(65)}`]),
        within.complete([]),
        within.complete([s2, s2]),
        within.complete([s2.slice(2)]),
      ];
    },
    // The opening asks for two signatures and the voucher for one.
    "SVM complete with a signature count other than the requests', or a signature that is not 64 bytes of base58, or a build input out of range": async () => {
      const doc = svmDoc();
      const c = es2Choice(doc);
      const u = unwrap(await batchSvm.build(c, H));
      const within = { required: doc, accepted: doc.accepts[0]!, channelConfig: V.ES4.config, maxClaimableAmount: 1000n };
      const w = unwrap(await batchSvm.buildWithin(within, H));
      const sig = base58.encode(new Uint8Array(64).fill(1));
      expect([u.requests.length, w.requests.length]).toEqual([2, 1]);
      return [
        u.complete([sig]),
        u.complete([sig, sig, sig]),
        w.complete([]),
        w.complete([sig, sig]),
        u.complete(["x", sig]),
        u.complete([sig, base58.encode(new Uint8Array(63).fill(1))]),
        u.complete([`0x${"ab".repeat(64)}`, sig]),
        w.complete([base58.encode(new Uint8Array(65).fill(1))]),
        await batchSvm.build({ ...c, deposit: 0n }, H),
        await batchSvm.build({ ...c, deposit: 2n ** 64n }, H),
        await batchSvm.build({ ...c, salt: 2n ** 64n }, H),
        await batchSvm.build({ ...c, openSlot: 2n ** 53n }, H),
        await batchSvm.build({ ...c, computeUnitLimit: 2 ** 32 }, H),
        // ES1's channel PDA, which is not a point on the Ed25519 curve, as the payer authorizer, which the
        // payment-channels program's open refuses (open.rs L271-273 at payment-channels 0c07d575).
        await batchSvm.build({ ...c, payerAuthorizer: V.ES1.channelPda }, H),
        await batchSvm.buildWithin({ ...within, maxClaimableAmount: -1n }, H),
      ];
    },
    "Cloudflare build when the challenge's legalContext hash is not h": async () => {
      const required: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [V.EC1.payload.accepted] };
      const doc = unwrap(batchCloudflare.advertise(required, H, V.fixed.link, V.EC1.payload.accepted));
      return [await batchCloudflare.build({ required: doc, accepted: doc.accepts[0]! }, H2)];
    },
  };

  it("names a case for every row that carries only case and expect, but the authSalt row, and no other", () => {
    expect(Object.keys(cases).sort()).toEqual(rows.map((r) => r.case).sort());
  });

  for (const row of rows) {
    it(row.case, async () => {
      expect(row.expect, "one refusal code").toMatch(/^[a-z0-9]+\/[a-z0-9-]+$/);
      const results = await cases[row.case]!();
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) expect(r).toEqual(refused(row.expect));
    });
  }
});
