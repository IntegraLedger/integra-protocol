// An x402 `upto` claim on Solana, keyed by its digest, whose transactions the module names before they are sent: the
// Solana module on x402's `UptoSvmScheme` of @x402/svm 2.31.0, unchanged, through the settler's /settle over HTTP. The
// claim is lcp's x402/upto/solana vector's opening, stamped by @x402/svm 2.31.0's own upto server holding the vector's
// receiver authorizer key (seed 03x32), so the voucher is the stock server's. The node is a Solana JSON-RPC stub that
// holds the chain's state: the channel account (encoded with the program's account layout, which the class itself
// decodes and checks), and each transaction the class sent, landed or not. What landed is the module's own read of the
// channel and its transactions; nothing here states it.
//
// x402's class refuses a second settle of one channel within its in-memory window (two minutes) as
// `duplicate_settlement`, wider than the opening's one minute of validity. So the cases where a claim is given to the
// class again, or two settles race for it, run on two settlers that share one database and one node: a second
// instance, or the same settler started again, as a deployment does.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  getArrayEncoder,
  getBase58Decoder,
  getBase58Encoder,
  getCompiledTransactionMessageDecoder,
  getI64Encoder,
  getStructEncoder,
  getTransactionDecoder,
  getU32Encoder,
  getU64Encoder,
  getU8Encoder,
} from "@solana/kit";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { encodeVoucherMessageBytes, getChannelDistributionHash, toFacilitatorSvmSigner } from "@x402/svm";
import { UptoSvmScheme as UptoSvmServer } from "@x402/svm/upto/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serveSettler } from "../src/core.js";
import { listed } from "../src/modules/index.js";
import { starter, type SolanaConfig } from "../src/modules/solana/index.js";
import { uptoClaimRead, type SentBlockhashes } from "../src/modules/solana/upto-claim.js";
import { freshDatabase, onLockedPort, stub, type Stub } from "./support.js";

const UPTO = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-upto-solana.json", import.meta.url), "utf8"));
const EXACT = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-solana.json", import.meta.url), "utf8"));
const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const CREDENTIAL = "dXB0by1jbGFpbS10ZXN0";
/** The payment-channels program, as @x402/svm 2.31.0's generated client names it: the owner of a channel account. */
const PAYMENT_CHANNELS_PROGRAM = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
/** The vector's opening, as lcp's build writes it and the buyer presents it. */
const OPENING: PaymentPayload = UPTO.buyer.rows.find((x: { input?: { presented?: unknown } }) => x.input?.presented !== undefined).input.presented;
const OPEN = OPENING.payload as { from: string; channelId: string; maxAmount: string; openSlot: number; nonce: string };
/** The resource server's charge after its handler ran. */
const CHARGE: PaymentRequirements = { ...OPENING.accepted, amount: "4000" };

const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const b58 = (b: Uint8Array) => getBase58Decoder().decode(b);

/** The channel account as the payment-channels program lays it out, open (status 0) or not. */
function channelAccount(status: number): string {
  const extra = OPENING.accepted.extra as { feePayer: string; receiverAuthorizer: string; withdrawDelay: number };
  const bytes = getStructEncoder([
    ["discriminator", getU8Encoder()],
    ["version", getU8Encoder()],
    ["bump", getU8Encoder()],
    ["status", getU8Encoder()],
    ["salt", getU64Encoder()],
    ["deposit", getU64Encoder()],
    ["settled", getU64Encoder()],
    ["payoutWatermark", getU64Encoder()],
    ["closureStartedAt", getI64Encoder()],
    ["payerWithdrawnAt", getI64Encoder()],
    ["gracePeriod", getU32Encoder()],
    ["distributionHash", getArrayEncoder(getU8Encoder(), { size: 32 })],
    ["payer", getAddressEncoder()],
    ["payee", getAddressEncoder()],
    ["authorizedSigner", getAddressEncoder()],
    ["mint", getAddressEncoder()],
    ["rentPayer", getAddressEncoder()],
    ["openSlot", getU64Encoder()],
  ] as never).encode({
    discriminator: 1,
    version: 1,
    bump: UPTO.EU1.bump,
    status,
    salt: BigInt(OPEN.nonce),
    deposit: BigInt(OPEN.maxAmount),
    settled: 0n,
    payoutWatermark: 0n,
    closureStartedAt: 0n,
    payerWithdrawnAt: 0n,
    gracePeriod: extra.withdrawDelay,
    distributionHash: [...getChannelDistributionHash([{ bps: 10_000, recipient: OPENING.accepted.payTo }] as never)],
    payer: OPEN.from,
    payee: extra.feePayer,
    authorizedSigner: extra.receiverAuthorizer,
    mint: OPENING.accepted.asset,
    rentPayer: extra.feePayer,
    openSlot: BigInt(OPEN.openSlot),
  } as never);
  return Buffer.from(bytes as Uint8Array).toString("base64");
}

/** A sent transaction: its id, its wire, the blockhash it was built on, and the slot it landed in, once it lands. */
interface Sent {
  txid: string;
  wire: string;
  blockhash: string;
  slot?: number;
}

/**
 * The chain the node serves. The channel is open until a claim of it lands. Each transaction sent lands at once,
 * unless the node is told to hold it in its pool; a landed one is finalized with no error.
 *
 * Its slots advance only when a test moves them, one block a slot. The `confirmed` bank is `lag` slots ahead of the
 * `finalized` one. Each blockhash belongs to the slot it was served at, and `isBlockhashValid` answers as an Agave node
 * does: at a commitment, true only where that commitment's bank holds the blockhash and is at most 150 blocks past it.
 * So a blockhash the `finalized` bank does not yet hold reads `false` at `finalized`, as does one that has ended.
 */
class Chain {
  readonly sent: Sent[] = [];
  readonly landed: Sent[] = [];
  /** The `finalized` bank's slot. */
  finalized = 1000;
  /** How many slots the `confirmed` bank is ahead of the `finalized` one. */
  lag = 0;
  /** The bank whose blockhash `getLatestBlockhash` serves: the stock signer asks for `finalized`'s. */
  blockhashAt: "finalized" | "confirmed" | "ahead" = "finalized";
  /** The slot each blockhash served belongs to. */
  readonly blockhashSlot = new Map<string, number>();
  /** How many of the next simulations fail, before anything is sent. */
  simulateFails = 0;
  /** How many of the next sends the node answers with an error, holding the transaction unlanded. */
  sendFails = 0;
  /** Whether the class's confirmation polls (no history search) are answered with an error. */
  confirmFails = false;
  /** Whether the next sends are held unlanded in the pool. */
  hold = false;
  /** Awaited before the node answers a call, given the method and its number among that method's calls from 1. */
  slow?: (method: string, n: number) => number;
  private blockhashes = 0;
  private counts = new Map<string, number>();

  get confirmed(): number {
    return this.finalized + this.lag;
  }

  /** The slots move on `n`, one block each. */
  advance(n: number): void {
    this.finalized += n;
  }

  /** Whether the bank at `commitment` holds `blockhash` and is at most 150 blocks past it. */
  valid(blockhash: string, commitment: "finalized" | "confirmed"): boolean {
    const at = this.blockhashSlot.get(blockhash);
    const bank = commitment === "finalized" ? this.finalized : this.confirmed;
    return at !== undefined && at <= bank && bank - at <= 150;
  }

  land(txid: string): void {
    const s = this.sent.find((t) => t.txid === txid)!;
    // It lands in the next block, one slot past the `confirmed` bank.
    s.slot ??= this.confirmed + 1;
    if (!this.landed.includes(s)) this.landed.push(s);
  }

  private json(s: Sent): unknown {
    const tx = getTransactionDecoder().decode(Buffer.from(s.wire, "base64"));
    // A version-0 message lists its instructions; a version-1 message carries a header and a payload for each.
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
      staticAccounts: string[];
      instructions?: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
      instructionHeaders?: { programAccountIndex: number }[];
      instructionPayloads?: { instructionAccountIndices: number[]; instructionData: Uint8Array }[];
    };
    const instructions =
      m.instructions?.map((ix) => ({ programIdIndex: ix.programAddressIndex, accounts: ix.accountIndices ?? [], data: b58(ix.data ?? new Uint8Array()) })) ??
      m.instructionHeaders!.map((h, i) => ({
        programIdIndex: h.programAccountIndex,
        accounts: m.instructionPayloads![i]!.instructionAccountIndices,
        data: b58(new Uint8Array(m.instructionPayloads![i]!.instructionData)),
      }));
    return {
      slot: s.slot,
      blockTime: UPTO.fixed.now,
      meta: { err: null, fee: 5000, loadedAddresses: { writable: [], readonly: [] } },
      transaction: {
        signatures: Object.values(tx.signatures).map((sig) => (sig ? b58(sig as Uint8Array) : "")),
        message: {
          accountKeys: m.staticAccounts,
          recentBlockhash: s.blockhash,
          instructions,
        },
      },
    };
  }

  async answer(method: string, params: unknown[]): Promise<{ result: unknown } | { error: string }> {
    const n = (this.counts.get(method) ?? 0) + 1;
    this.counts.set(method, n);
    const ms = this.slow?.(method, n) ?? 0;
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    const commitment = (params.find((x) => typeof x === "object" && x !== null && "commitment" in x) as { commitment?: string } | undefined)?.commitment;
    const context = { slot: commitment === "confirmed" || commitment === "processed" ? this.confirmed : this.finalized };
    switch (method) {
      case "getAccountInfo": {
        if (params[0] !== OPEN.channelId) return { result: { context, value: null } };
        const data = channelAccount(this.landed.length > 0 ? 1 : 0);
        return { result: { context, value: { data: [data, "base64"], executable: false, lamports: 2_000_000, owner: PAYMENT_CHANNELS_PROGRAM, rentEpoch: 0, space: 256 } } };
      }
      case "getLatestBlockhash": {
        // A signer whose node is ahead of this one is served a blockhash of a slot this node has not reached.
        const slot = this.blockhashAt === "finalized" ? this.finalized : this.blockhashAt === "confirmed" ? this.confirmed : this.confirmed + 1;
        const blockhash = b58(createHash("sha256").update(`blockhash ${++this.blockhashes}`).digest());
        this.blockhashSlot.set(blockhash, slot);
        return { result: { context, value: { blockhash, lastValidBlockHeight: slot + 150 } } };
      }
      case "simulateTransaction":
        if (this.simulateFails > 0) {
          this.simulateFails--;
          return { result: { context, value: { err: { InstructionError: [2, { Custom: 1 }] }, logs: [], accounts: null, unitsConsumed: 0, returnData: null } } };
        }
        return { result: { context, value: { err: null, logs: [], accounts: null, unitsConsumed: 1000, returnData: null } } };
      case "sendTransaction": {
        const wire = params[0] as string;
        const tx = getTransactionDecoder().decode(Buffer.from(wire, "base64"));
        const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as { lifetimeToken: string };
        const s = { txid: b58(Object.values(tx.signatures)[0] as Uint8Array), wire, blockhash: m.lifetimeToken };
        this.sent.push(s);
        if (this.sendFails > 0) {
          this.sendFails--;
          return { error: "the node's answer to the send failed" };
        }
        if (!this.hold) this.land(s.txid);
        return { result: s.txid };
      }
      case "getSignatureStatuses": {
        const history = (params[1] as { searchTransactionHistory?: boolean } | undefined)?.searchTransactionHistory === true;
        if (!history && this.confirmFails) return { error: "the node did not answer the status" };
        const value = (params[0] as string[]).map((sig) =>
          this.landed.some((t) => t.txid === sig) ? { slot: 1000, confirmations: null, err: null, confirmationStatus: "finalized" } : null,
        );
        return { result: { context, value } };
      }
      case "isBlockhashValid":
        return { result: { context, value: this.valid(params[0] as string, commitment === "confirmed" || commitment === "processed" ? "confirmed" : "finalized") } };
      case "getSignaturesForAddress":
        if (params[0] !== OPEN.channelId) return { result: [] };
        return { result: [...this.landed].reverse().map((t) => ({ signature: t.txid, slot: t.slot, err: null, memo: null, blockTime: UPTO.fixed.now, confirmationStatus: "finalized" })) };
      case "getTransaction": {
        const s = this.landed.find((t) => t.txid === params[0]);
        return { result: s === undefined ? null : this.json(s) };
      }
      case "getSlot":
        return { result: context.slot };
      default:
        return { error: `the stub answers no ${method}` };
    }
  }
}

let chain: Chain;
let node: Stub | undefined;
let db: Awaited<ReturnType<typeof freshDatabase>> | undefined;
const servers: { close(): Promise<void> }[] = [];

beforeEach(() => {
  // x402's class reads the voucher's window against Date.now(), and the vector opens at `now`; the settler's claim
  // holds are on Date.now() too, so the clock moves on from `now` as real time does.
  vi.useFakeTimers({ toFake: ["Date"], now: UPTO.fixed.now * 1000, shouldAdvanceTime: true });
  chain = new Chain();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const s of servers.splice(0)) await s.close();
  await node?.close();
  await db?.drop();
  for (const d of apart.splice(0)) await d.drop();
  node = db = undefined;
}, 60_000);

/** A settler on the shared database and node: its /settle. */
/** Databases of settlers that share nothing with the others but the node: another facilitator. */
const apart: Awaited<ReturnType<typeof freshDatabase>>[] = [];

/** A settler on the shared database and node, or with `own`, on a database of its own: its /settle. */
async function settler(settleWaitMs = 5_000, own = false): Promise<(b: unknown) => Promise<unknown>> {
  node ??= await stub(async (_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    const a = await chain.answer(method, params ?? []);
    return "error" in a ? { jsonrpc: "2.0", id, error: { code: -32000, message: a.error } } : { jsonrpc: "2.0", id, result: a.result };
  });
  db ??= await freshDatabase();
  const store = own ? (apart[apart.push(await freshDatabase()) - 1]!) : db;
  const key = await createKeyPairSignerFromPrivateKeyBytes(hex(EXACT.fixed.feePayerSeed));
  const solana: SolanaConfig[] = [{ network: DEVNET, node: node.url, signer: toFacilitatorSvmSigner(key, { defaultRpcUrl: node.url }) }];
  const { port, server } = await onLockedPort((p) =>
    serveSettler(
      { listen: `127.0.0.1:${p}`, store: { url: store.url }, settleWaitMs, credential: CREDENTIAL, operatorLog: () => {}, solana },
      [listed("solana", async () => ({ starter }))] as const,
    ),
  );
  servers.push(server);
  const headers = { "content-type": "application/json", authorization: `Bearer ${CREDENTIAL}` };
  return async (b) => (await fetch(`http://127.0.0.1:${port}/settle`, { method: "POST", headers, body: JSON.stringify(b) })).json();
}

/** The claim x402's upto server sends after its handler ran: the opening, stamped and given the server's voucher. */
async function claim(): Promise<PaymentPayload> {
  const authorizer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3));
  expect(authorizer.address).toBe(UPTO.fixed.receiverAuthorizer);
  const server = new UptoSvmServer({ receiverAuthorizerSigner: authorizer } as never);
  const stamp = (await server.enrichSettlementPayload({ phase: "after-handler", paymentPayload: OPENING, requirements: CHARGE } as never)) as Record<string, unknown>;
  expect(stamp).toMatchObject({ type: "claim", voucherSignature: expect.any(String) });
  return { ...OPENING, payload: { ...OPENING.payload, ...stamp } };
}

const body = (p: PaymentPayload, requirements: PaymentRequirements = CHARGE) => ({ x402Version: 2, paymentPayload: p, paymentRequirements: requirements });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** x402's class's success for the claim: it names the amount it settled, the charge. */
const landedBy = (transaction: string) => ({ success: true, transaction, network: DEVNET, amount: CHARGE.amount, payer: OPEN.from });
/** The settler's success where its read of the chain, not the class, shows the claim landed. */
const readLanded = (transaction: string) => ({ success: true, transaction, network: DEVNET, payer: OPEN.from });
const pendingAt = (transaction: string) => ({ success: false, errorReason: "settlement_pending", transaction, network: DEVNET });
const held = (transaction: string) => ({ success: false, errorReason: "invalid_transaction_state", transaction, network: DEVNET });
/** The members of a settle answer the class decides. */
const decided = (a: unknown) => {
  const r = a as { success: boolean; errorReason?: string; transaction: string };
  return { success: r.success, errorReason: r.errorReason, transaction: r.transaction };
};

describe("x402/upto/solana: a claim keyed by its digest, whose transactions the module names before sending them", () => {
  it("gives the identical claim to the class again where the class refused it before sending anything", async () => {
    const settle = await settler();
    const c = await claim();
    // The class's simulation of its settle fails: it refuses, and nothing is sent.
    chain.simulateFails = 1;
    expect(decided(await settle(body(c)))).toEqual({ success: false, errorReason: "invalid_upto_svm_settlement_simulation", transaction: "" });
    expect(chain.sent).toHaveLength(0);
    const answer = await settle(body(c));
    expect(chain.sent).toHaveLength(1);
    expect(answer).toEqual(landedBy(chain.sent[0]!.txid));
    // Final: a repeat is answered from the record and sends nothing.
    expect(await settle(body(c))).toEqual(held(chain.sent[0]!.txid));
    expect(chain.sent).toHaveLength(1);
  });

  it("answers pending naming the transaction it sent where the class answers a failure naming none, never the class's refusal, and success once it lands", async () => {
    const settle = await settler();
    const c = await claim();
    // The node takes the send and its answer fails: x402's class answers naming no transaction.
    chain.sendFails = 1;
    const first = await settle(body(c));
    expect(chain.sent).toHaveLength(1);
    const sent = chain.sent[0]!.txid;
    expect(first).toEqual(pendingAt(sent));
    expect(await settle(body(c))).toEqual(pendingAt(sent));
    chain.land(sent);
    expect(await settle(body(c))).toEqual(readLanded(sent));
    expect(chain.sent).toHaveLength(1);
  });

  it("gives the claim again only once the chain shows the transaction sent for it unable to land", async () => {
    const settle = await settler();
    const c = await claim();
    // The class sends, and its wait for the confirmation fails: the transaction is in the node's pool.
    chain.hold = true;
    chain.confirmFails = true;
    expect(await settle(body(c))).toEqual(pendingAt(chain.sent[0]!.txid));
    const first = chain.sent[0]!;
    chain.confirmFails = false;
    chain.hold = false;
    // Its blockhash still valid, it may land: pending, nothing sent again.
    expect(await settle(body(c))).toEqual(pendingAt(first.txid));
    expect(chain.sent).toHaveLength(1);
    // Its blockhash ended and the node holds no status for it: it can never land, and the claim is given again. The
    // class this settler holds refuses a second settle of the channel within its window; a second settler on the same
    // store gives it to its own class, which sends.
    chain.advance(200);
    expect(chain.valid(first.blockhash, "finalized")).toBe(false);
    expect(decided(await settle(body(c)))).toEqual({ success: false, errorReason: "duplicate_settlement", transaction: "" });
    expect(chain.sent).toHaveLength(1);
    const again = await settler();
    const answer = await again(body(c));
    expect(chain.sent).toHaveLength(2);
    expect(answer).toEqual(landedBy(chain.sent[1]!.txid));
  });

  it("keeps a claim pending, sending nothing again, while its blockhash is one the node's finalized bank does not hold yet", async () => {
    // The fee payer's signer builds on a `confirmed` blockhash, 30 slots ahead of the node's `finalized` bank, which
    // therefore answers `isBlockhashValid` false for it: no expiry is shown, and nothing is given to a class again.
    chain.lag = 30;
    chain.blockhashAt = "confirmed";
    const settle = await settler();
    const c = await claim();
    chain.hold = true;
    chain.confirmFails = true;
    expect(await settle(body(c))).toEqual(pendingAt(chain.sent[0]!.txid));
    const first = chain.sent[0]!;
    chain.confirmFails = false;
    expect(chain.valid(first.blockhash, "finalized")).toBe(false);
    expect(chain.valid(first.blockhash, "confirmed")).toBe(true);
    expect(await settle(body(c))).toEqual(pendingAt(first.txid));
    // A second settler on the same store, whose class holds no window for the channel, sends nothing either.
    const again = await settler();
    expect(await again(body(c))).toEqual(pendingAt(first.txid));
    // 120 slots on, the finalized bank holds the blockhash and it is still valid: pending.
    chain.advance(120);
    expect(await again(body(c))).toEqual(pendingAt(first.txid));
    expect(chain.sent).toHaveLength(1);
    // The one transaction lands: success, from the one send.
    chain.land(first.txid);
    expect(await again(body(c))).toEqual(readLanded(first.txid));
    expect(chain.sent).toHaveLength(1);
  });

  it("keeps a claim pending, sending nothing again, while the node has never answered its blockhash valid", async () => {
    // The signer's node is ahead of the settler's read node: the blockhash is of a slot the read node has not reached,
    // so it reads false at both commitments. Without a `true` at `confirmed` first, a `false` decides nothing.
    chain.blockhashAt = "ahead";
    const settle = await settler();
    const c = await claim();
    chain.hold = true;
    chain.confirmFails = true;
    expect(await settle(body(c))).toEqual(pendingAt(chain.sent[0]!.txid));
    const first = chain.sent[0]!;
    chain.confirmFails = false;
    expect(chain.valid(first.blockhash, "confirmed")).toBe(false);
    const again = await settler();
    expect(await again(body(c))).toEqual(pendingAt(first.txid));
    expect(chain.sent).toHaveLength(1);
    // The read node reaches the blockhash's slot, then its blockhash ends 150 blocks later: the claim is given again.
    chain.advance(1);
    expect(await again(body(c))).toEqual(pendingAt(first.txid));
    chain.advance(200);
    chain.hold = false;
    const third = await settler();
    const answer = await third(body(c));
    expect(chain.sent).toHaveLength(2);
    expect(answer).toEqual(landedBy(chain.sent[1]!.txid));
  });

  it("answers success for the identical claim it gave to its class where the chain shows it landed by another route", async () => {
    const settle = await settler();
    const c = await claim();
    // This settler's class sends, and its wait for the confirmation fails: the transaction stays in the node's pool.
    chain.hold = true;
    chain.confirmFails = true;
    expect(await settle(body(c))).toEqual(pendingAt(chain.sent[0]!.txid));
    chain.confirmFails = false;
    chain.hold = false;
    // Another facilitator, sharing nothing with this settler, is given the same claim; its class builds the claim on
    // a later blockhash and lands it: another transaction, carrying the same voucher.
    chain.advance(1);
    const elsewhere = await settler(5_000, true);
    expect(await elsewhere(body(c))).toEqual(landedBy(chain.sent[1]!.txid));
    const landed = chain.sent[1]!.txid;
    expect(landed).not.toBe(chain.sent[0]!.txid);
    // The repeat to this settler: the chain shows this claim's voucher landed, so its body is the one presented.
    expect(await settle(body(c))).toEqual(readLanded(landed));
    expect(chain.sent).toHaveLength(2);
  });

  it("answers one success for one landed claim where two bodies carry its voucher: the one whose row sent it", async () => {
    const settle = await settler();
    const c = await claim();
    const signed = c.payload as Record<string, unknown>;
    // Another body carrying the same voucher: the buyer's signed opening, one second earlier in its window. The voucher
    // does not cover it, so it is its own row.
    const twin = { ...c, payload: { ...signed, validAfter: (signed["validAfter"] as number) - 1 } } as PaymentPayload;
    // The claim's send is taken by the node, whose answer fails: the transaction sits unlanded.
    chain.sendFails = 1;
    chain.hold = true;
    expect(await settle(body(c))).toEqual(pendingAt(chain.sent[0]!.txid));
    const sent = chain.sent[0]!.txid;
    // The twin is given to the class too, which holds the channel's window and sends nothing.
    expect(decided(await settle(body(twin)))).toEqual({ success: false, errorReason: "duplicate_settlement", transaction: "" });
    chain.hold = false;
    chain.land(sent);
    // The twin's repeat is read first: the transaction is the claim's row's, not the twin's.
    expect(await settle(body(twin))).toEqual(held(sent));
    expect(await settle(body(c))).toEqual(readLanded(sent));
    expect(chain.sent).toHaveLength(1);
  });

  it("answers one success for one claim landed by another route where two bodies given to its class carry its voucher", async () => {
    const settle = await settler();
    const c = await claim();
    const signed = c.payload as Record<string, unknown>;
    const twin = { ...c, payload: { ...signed, validAfter: (signed["validAfter"] as number) - 1 } } as PaymentPayload;
    // Both are given to this settler's class while its send fails before reaching the node: nothing it sends lands.
    chain.simulateFails = 2;
    expect(decided(await settle(body(c)))).toEqual({ success: false, errorReason: "invalid_upto_svm_settlement_simulation", transaction: "" });
    expect(decided(await settle(body(twin)))).toEqual({ success: false, errorReason: "invalid_upto_svm_settlement_simulation", transaction: "" });
    expect(chain.sent).toHaveLength(0);
    // Another facilitator lands the claim.
    const elsewhere = await settler(5_000, true);
    expect(await elsewhere(body(c))).toEqual(landedBy(chain.sent[0]!.txid));
    const landed = chain.sent[0]!.txid;
    // The first row read against it is shown as its body; the other is not this settler's success.
    expect(await settle(body(c))).toEqual(readLanded(landed));
    expect(await settle(body(twin))).toEqual(held(landed));
    expect(chain.sent).toHaveLength(1);
  });

  it("answers success for a claim landed by another route only to a row given to its class before it landed", async () => {
    const settle = await settler();
    const c = await claim();
    const signed = c.payload as Record<string, unknown>;
    const twin = { ...c, payload: { ...signed, validAfter: (signed["validAfter"] as number) - 1 } } as PaymentPayload;
    // The claim is given to this settler's class, whose simulation fails: nothing is sent.
    chain.simulateFails = 1;
    expect(decided(await settle(body(c)))).toEqual({ success: false, errorReason: "invalid_upto_svm_settlement_simulation", transaction: "" });
    // Another facilitator lands it; the chain moves past the slot it landed in.
    const elsewhere = await settler(5_000, true);
    expect(await elsewhere(body(c))).toEqual(landedBy(chain.sent[0]!.txid));
    const landed = chain.sent[0]!.txid;
    chain.advance(2);
    // A twin body carrying the same voucher, presented only now and read first: it was given to the class after the
    // claim landed, so it is not the body that landed.
    expect(await settle(body(twin))).toEqual(held(landed));
    expect(await settle(body(c))).toEqual(readLanded(landed));
    expect(chain.sent).toHaveLength(1);
  });

  it("sends nothing from a settle that outlasted its hold once another settle took the claim: one send, one success", async () => {
    // Two settlers on one store, each with its own class. The first one's class takes longer than the hold (3 s)
    // simulating its settle, and the second, which took the claim at 3.5 s, is still sending (2 s) when the first
    // names its transaction: no final row stops the first from sending. On one clock its hold and its deadline end
    // together, so its naming write is past its deadline and refused before the fence is asked; the test below stops
    // the first with its deadline not passed, where the fence alone does.
    const one = await settler(3_000);
    const two = await settler(3_000);
    const c = await claim();
    chain.slow = (method, n) => (method === "simulateTransaction" && n === 1 ? 4_500 : method === "sendTransaction" ? 2_000 : 0);
    const first = one(body(c));
    await sleep(3_500);
    const second = await two(body(c));
    const answers = [await first, second];
    expect(chain.sent).toHaveLength(1);
    expect(answers.filter((a) => (a as { success: boolean }).success)).toHaveLength(1);
    // The one send is the second settle's.
    expect(second).toEqual(landedBy(chain.sent[0]!.txid));
  });

  it("sends another body under the claimed digest nothing: the identical claim alone is given again", async () => {
    const settle = await settler();
    const c = await claim();
    chain.simulateFails = 1;
    expect(decided(await settle(body(c)))).toEqual({ success: false, errorReason: "invalid_upto_svm_settlement_simulation", transaction: "" });
    // The same signed claim and charge under other requirements: the digest the record keys it by holds the network,
    // the charge and the payload, so this is the claimed instrument; the body is another.
    const other = { ...CHARGE, maxTimeoutSeconds: CHARGE.maxTimeoutSeconds + 1 };
    expect(await settle(body(c, other))).toEqual(held(""));
    expect(chain.sent).toHaveLength(0);
    const answer = await settle(body(c));
    expect(chain.sent).toHaveLength(1);
    expect(answer).toEqual(landedBy(chain.sent[0]!.txid));
  });
});

describe("x402/upto/solana: a settle whose hold another settle took, within its own deadline", () => {
  it("names and sends nothing once another settle took the claim, the row not final and its own deadline not passed: one send", async () => {
    // Two settlers on one store, each with its own class. The holds are read by the wall clock, which moves on past
    // the first settle's hold while that settle's own deadline, on the process's monotonic clock, has not passed: a
    // second settler whose clock runs ahead takes the claim as this one does.
    const one = await settler();
    const two = await settler();
    const c = await claim();
    // The node answers the first simulation (the first settle's class) and the first send (the second settle's) only
    // once the test lets it.
    const simulated = Promise.withResolvers<void>();
    const simulate = Promise.withResolvers<void>();
    const sending = Promise.withResolvers<void>();
    const send = Promise.withResolvers<void>();
    const answer = chain.answer.bind(chain);
    const calls = new Map<string, number>();
    chain.answer = async (method, params) => {
      const n = (calls.get(method) ?? 0) + 1;
      calls.set(method, n);
      if (method === "simulateTransaction" && n === 1) {
        simulated.resolve();
        await simulate.promise;
      }
      if (method === "sendTransaction" && n === 1) {
        sending.resolve();
        await send.promise;
      }
      return answer(method, params);
    };
    const started = performance.now();
    const first = one(body(c));
    await simulated.promise;
    vi.setSystemTime(Date.now() + 6_000);
    // The second takes the claim and sends; its send is out, so the row is not final.
    const second = two(body(c));
    await sending.promise;
    // The first goes on to name its transaction: the claim is no longer its own.
    simulate.resolve();
    const firstAnswer = await first;
    expect(performance.now() - started).toBeLessThan(5_000);
    // The second settle's send, still held at the node, is the only one asked.
    expect(calls.get("sendTransaction")).toBe(1);
    send.resolve();
    const secondAnswer = await second;
    expect(chain.sent).toHaveLength(1);
    expect(secondAnswer).toEqual(landedBy(chain.sent[0]!.txid));
    expect((firstAnswer as { success: boolean }).success).toBe(false);
  });
});

describe("x402/upto/solana: the read of a landed claim, by the voucher the program checked", () => {
  const ED25519 = "Ed25519SigVerify111111111111111111111111111";
  /** The signature of the transaction that sealed the channel. */
  const SETTLED = b58(new Uint8Array(64).fill(7));
  const enc = (s: string) => new Uint8Array(getBase58Encoder().encode(s));

  /**
   * The ed25519 precompile instruction that checks `signature` by `signer` over `message`, as @x402/svm 2.31.0's
   * `buildEd25519VerifyInstruction` writes it (dist/esm/chunk-DP3B4MQJ.mjs:582-612) and the payment-channels program
   * parses it (solana-foundation/payment-channels ab36e9b4, `instructions/helpers/ed25519/parse.rs`): one signature, its
   * offsets into the instruction itself, the public key at 16, the signature at 48 and the message at 112.
   */
  function ed25519Check(signer: string, signature: string, message: Uint8Array): string {
    const data = new Uint8Array(112 + message.length);
    const view = new DataView(data.buffer);
    data[0] = 1;
    for (const [at, v] of [[2, 48], [4, 0xffff], [6, 16], [8, 0xffff], [10, 112], [12, message.length], [14, 0xffff]] as const) view.setUint16(at, v, true);
    data.set(enc(signer), 16);
    data.set(enc(signature), 48);
    data.set(message, 112);
    return b58(data);
  }

  /** The voucher x402's upto server stamps for a charge of `amount`, as `claim` stamps the vector's charge. */
  async function voucherFor(amount: string): Promise<{ signature: string; message: Uint8Array }> {
    const authorizer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3));
    const server = new UptoSvmServer({ receiverAuthorizerSigner: authorizer } as never);
    const stamp = (await server.enrichSettlementPayload({ phase: "after-handler", paymentPayload: OPENING, requirements: { ...CHARGE, amount } } as never)) as { voucherSignature: string };
    const expiresAt = BigInt((OPENING.payload as { expiresAt: number }).expiresAt);
    return { signature: stamp.voucherSignature, message: encodeVoucherMessageBytes({ channelId: OPEN.channelId, cumulativeAmount: BigInt(amount), expiresAt }) };
  }

  /** A node whose channel is sealed by one finalized transaction holding `checks`, in order, then the program's `settle_and_seal` with a voucher. */
  async function sealedBy(checks: readonly string[]): Promise<Stub> {
    const feePayer = (OPENING.accepted.extra as { feePayer: string }).feePayer;
    const keys = [feePayer, OPEN.channelId, OPEN.from, "Sysvar1nstructions1111111111111111111111111", ED25519, PAYMENT_CHANNELS_PROGRAM];
    const instructions = [
      ...checks.map((data) => ({ programIdIndex: 4, accounts: [], data, stackHeight: null })),
      { programIdIndex: 5, accounts: [2, 1, 3], data: b58(new Uint8Array([4, 1])), stackHeight: null },
    ];
    const tx = { slot: 1000, meta: { err: null, fee: 5000, loadedAddresses: { writable: [], readonly: [] } }, transaction: { signatures: [SETTLED], message: { accountKeys: keys, recentBlockhash: OPEN.channelId, instructions } } };
    return stub(async (_path, body) => {
      const { id, method, params } = body as { id: number; method: string; params: unknown[] };
      const result =
        method === "getSignaturesForAddress" && params[0] === OPEN.channelId
          ? [{ signature: SETTLED, slot: 1000, err: null, memo: null, confirmationStatus: "finalized" }]
          : method === "getTransaction" && params[0] === SETTLED
            ? tx
            : method === "getAccountInfo" && params[0] === OPEN.channelId
              ? { context: { slot: 1000 }, value: { data: [channelAccount(1), "base64"], executable: false, lamports: 2_000_000, owner: PAYMENT_CHANNELS_PROGRAM, rentEpoch: 0, space: 256 } }
              : null;
      return { jsonrpc: "2.0", id, result };
    });
  }

  /** No transaction the settler named for the claim: the read rests on the chain alone. */
  const noneSent: SentBlockhashes = {
    remember: async () => {},
    blockhashOf: async () => undefined,
    validAt: async () => {},
    validSince: async () => undefined,
    given: async () => {},
    givenAt: async () => undefined,
    landedFor: async () => false,
  };

  // solana-foundation/payment-channels ab36e9b4: `settle_and_seal` checks a voucher only where its argument byte is not
  // zero (`settle_and_seal.rs`, `process`), and then only in the instruction just before it (`helpers/voucher.rs`,
  // `verify_voucher`, the instruction at `current - 1`), whose public key must be the channel's authorized signer and
  // whose message is the voucher. The read took a settle as this claim's where any ed25519 instruction of the
  // transaction held this claim's voucher signature: a transaction that settled the channel under another voucher, this
  // claim's check sitting before the checked one, was answered settled for a claim that never landed.
  it("answers a settle that checked another voucher instrument-consumed, though this claim's check is in the transaction, and settled where its own is the one checked", async () => {
    const c = await claim();
    const own = await voucherFor(CHARGE.amount);
    expect(own.signature).toBe((c.payload as { voucherSignature: string }).voucherSignature);
    const other = await voucherFor("5000");
    const signer = (OPENING.payload as { authorizedSigner: string }).authorizedSigner;
    const read = () => uptoClaimRead(node!.url, { payload: c, requirements: CHARGE }, { deadline: performance.now() + 10_000, row: "row" }, noneSent);

    node = await sealedBy([ed25519Check(signer, own.signature, own.message), ed25519Check(signer, other.signature, other.message)]);
    // The failure states as through the finalized slot the channel's account was read at, its answer's context slot.
    expect(await read()).toEqual({ state: "failed", reason: "instrument-consumed", transaction: SETTLED, through: 1000n, foreign: [] });
    expect(node.calls.map((x) => (x.body as { method: string }).method)).toContain("getTransaction");
    await node.close();

    node = await sealedBy([ed25519Check(signer, other.signature, other.message), ed25519Check(signer, own.signature, own.message)]);
    expect(await read()).toMatchObject({ state: "settled", transaction: SETTLED });
  });
});
