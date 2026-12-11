// The Hedera reads at coverage `none`, x402/exact/hedera/transfer-executor and mpp/session/hedera/stock, of an old
// payment: one the payer made to the same seller before the sale's agreement settled. Nothing the payer signs carries
// H, so any payment between the two accounts can be named for the sale. The read placed it against the position at
// issue alone, an earlier block, or against nothing where the offer stated none, and answered it `settled`. A payment
// is the sale's only where it comes after the agreement the seller's offer states (read-status rule 7): it is never
// `settled`, whatever position the offer states.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/core.js";
import { exactHederaExecutor, executorStatus, hederaIdDigest, type HederaReader, type MirrorBlock, type MirrorEntry } from "../src/hedera.js";
import { hederaStockStatus, type HederaStockReader } from "../src/hedera-session.js";
import { sessionHederaStock, type MppChallenge } from "../src/mpp.js";
import type { PaymentRequirements } from "../src/x402.js";
import { blockEndingAt, NO_WALK } from "./hedera-blocks.js";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));
const X = load("x402-exact-hedera-transfer-executor.json");
const S = load("mpp-session-hedera-solana-xrpl.json");

/** The read under an offer stating the position at issue and the block its agreement settled by, where given. */
type Read = (issued: number | undefined, agreed: number | undefined) => Promise<unknown>;
const hashOf = (block: number): string => `0x${block.toString(16).padStart(64, "0")}`;
const at = (block: number) => ({ number: String(block), hash: hashOf(block) });

// The transfer-executor: x402's example record, at 1755500003.000000001, named by the facilitator. Block 100 ends
// before it, 101 after it, and 102 is the mirror's newest.
const ENTRIES = X.status.rows[0].entries as MirrorEntry[];
const ENDS: Readonly<Record<number, string>> = { 90: "1755498000.000000000", 100: "1755499000.000000000", 101: "1755500005.000000000", 102: "1755500010.000000000" };
const block = (n: number): MirrorBlock => ({ ...blockEndingAt(ENDS[n]!, n), hash: hashOf(n) });
const mirror: HederaReader = {
  network: "hedera:testnet",
  transactions: async () => ENTRIES,
  newestBlock: async () => block(102),
  ...NO_WALK,
  blocks: async ({ first, last }) => Object.keys(ENDS).map(Number).filter((n) => n >= first && n <= last).map(block),
  oldest: async () => "archival",
  created: async () => [],
  newest: async () => [],
  accountTransactions: async () => ({ transactions: [], next: null }),
};
const executor: Read = async (issued, agreed) => {
  const extra = { ...X.fixed.O.extra, ...(issued === undefined ? {} : { legalContextPosition: at(issued) }), ...(agreed === undefined ? {} : { legalContextAgreement: { position: at(agreed) } }) };
  const option: PaymentRequirements = { ...X.fixed.O, extra };
  const H = X.fixed.H as `0x${string}`;
  const doc = exactHederaExecutor.advertise({ x402Version: 2, resource: X.fixed.resource, accepts: [option] }, H, X.fixed.link, option);
  if ("refused" in doc) throw new Error(doc.code);
  const built = await exactHederaExecutor.build({ required: doc, accepted: option, now: X.fixed.now }, H);
  if ("refused" in built) throw new Error(built.code);
  const payment = built.complete(X.fixed.payload);
  if ("refused" in payment) throw new Error(payment.code);
  const ref = await exactHederaExecutor.reference(payment, option);
  if ("refused" in ref) throw new Error(ref.code);
  expect(ref.idDigest).toBe(await hederaIdDigest("0.0.5001"));
  return executorStatus({ ...ref, transaction: X.status.reference.transaction }, mirror, { act: "payment", finality: "consensus" });
};

// The session: HS7's first opening, in the relay's block 40845556.
const ROW = S.HS7.rows[0];
const OPENED = 40845556;
const PLACED = S.SS1.hedera.placed as MppChallenge;
const relay = {
  network: "hedera:testnet",
  blockNumber: async () => BigInt(OPENED + 100),
  receipt: async (tx) => ({ ...ROW.relay.receipt, transactionHash: tx, blockNumber: BigInt(OPENED) }),
  transaction: async () => null,
  account: async (address) => ROW.mirror.accounts[address.toLowerCase()] ?? null,
  contractResult: async () => null,
  oldestBlock: async () => "archival",
  transactions: async () => null,
  blockOf: async () => null,
  blockHash: async (n) => hashOf(Number(n)) as `0x${string}`,
} as HederaStockReader;
const session: Read = async (issued, agreed) => {
  const members = JSON.parse(Buffer.from(PLACED.opaque!, "base64url").toString("utf8"));
  const opaque = canonicalJson({
    ...members,
    ...(issued === undefined ? {} : { legalContextPosition: JSON.stringify(at(issued)) }),
    ...(agreed === undefined ? {} : { legalContextAgreement: JSON.stringify({ position: at(agreed) }) }),
  }) as string;
  const challenge = { ...PLACED, opaque: Buffer.from(opaque, "utf8").toString("base64url") };
  const payload = { action: "open", channelId: ROW.reference.channel, txHash: ROW.reference.transaction, cumulativeAmount: "0", signature: "0x22" };
  const ref = await sessionHederaStock.reference({ challenge, payload } as never, challenge);
  if ("refused" in ref) throw new Error(ref.code);
  return hederaStockStatus(ref, relay, { act: "payment", finality: "finalized" });
};

describe.each([
  ["x402/exact/hedera/transfer-executor", executor, { issued: 90, before: 100, after: 101 }, "0.0.9000-1755500000-000000000"],
  ["mpp/session/hedera/stock", session, { issued: OPENED - 100, before: OPENED - 1, after: OPENED + 1 }, ROW.reference.transaction as string],
] as const)("%s: a payment made before the sale's agreement", (_id, read, blocks, transaction) => {
  // The position at issue, a block before the payment; and none.
  for (const issued of [blocks.issued, undefined]) {
    it(`the position at issue ${issued === undefined ? "not stated" : "before the payment"}: never settled`, async () => {
      expect(await read(issued, undefined)).toMatchObject({ state: "pending", reason: "agreement-unshown", transaction, rangeLeft: false });
      expect(await read(issued, blocks.after)).toMatchObject({ state: "failed", reason: "before-position", transaction });
      // The twin: the same payment, for a sale whose agreement settled before it.
      expect(await read(issued, blocks.before)).toMatchObject({ state: "settled", transaction });
    });
  }
});
