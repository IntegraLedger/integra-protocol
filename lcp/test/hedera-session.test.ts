// Runs mpp/session/hedera/stock through its codec: the challenge check, the resume, bound, reference, broadcaster and
// the read of HS7's rows (mpp-session-hedera-solana-xrpl.json). Every expected value is the file's or names its source.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pairingsOf, sessionHederaStock, sessionResume, type MppChallenge, type MppCredential } from "../src/mpp.js";
import { hederaStockStatus, type HederaStockReader, type HederaStockRef } from "../src/hedera-session.js";
import type { EvmReceipt } from "../src/internal/evm.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/mpp-session-hedera-solana-xrpl.json", import.meta.url), "utf8"));
const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const request = (r: object): string => b64(r);

/** SS1's hedera challenge as issued, and as placed. */
const ISSUED: MppChallenge = V.SS1.hedera.challenge;
const PLACED: MppChallenge = V.SS1.hedera.placed;

interface Row {
  case: string;
  /** The reference, its position at issue's `number` a decimal string as the challenge states it. */
  reference: Omit<HederaStockRef, "position"> & { position?: { number: string; hash: `0x${string}` } };
  relay: {
    /** The relay's `eth_blockNumber`, the newest block it serves. */
    head: string;
    receipt: (Omit<EvmReceipt, "blockNumber" | "transactionHash"> & { blockNumber: string }) | null | "reader-error";
    transaction?: { to: string | null; input: string } | null;
  };
  mirror: { accounts: Record<string, string>; contractResult?: { result: string } | null; oldestBlock: string };
  expect: unknown;
}

/**
 * A reader answering a row: the relay's newest block, its receipt and transaction, each for the transaction asked, the
 * mirror's accounts by address, the `result` of its contract result for the hash (null for its 404; a row that gives
 * none fails its read), and its oldest block.
 */
function readerOf(row: Row, network = "hedera:testnet"): HederaStockReader {
  return {
    network: network as HederaStockReader["network"],
    blockNumber: async () => BigInt(row.relay.head),
    receipt: async (tx) => {
      const r = row.relay.receipt;
      if (r === "reader-error") throw new Error("transport");
      return r === null ? null : { ...r, transactionHash: tx, blockNumber: BigInt(r.blockNumber) };
    },
    transaction: async (tx) => {
      const t = row.relay.transaction;
      return (t === undefined || t === null ? null : { hash: tx, ...t }) as never;
    },
    account: async (address) => row.mirror.accounts[address.toLowerCase()] ?? null,
    contractResult: async () => {
      const c = row.mirror.contractResult;
      if (c === undefined) throw new Error("the row gives no contract result");
      return c === null ? null : c.result;
    },
    oldestBlock: async () => (row.mirror.oldestBlock === "archival" ? "archival" : BigInt(row.mirror.oldestBlock)),
  };
}

/** The answer with its block numbers in decimal, as the file writes them. */
const plain = (a: unknown): unknown => JSON.parse(JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

const asked = { act: "payment" as const, finality: "finalized" as const };

/** A row's reference as the read takes it: its position's number a bigint. */
const refOf = (row: Row): HederaStockRef => {
  const { position, ...ref } = row.reference;
  return position === undefined ? ref : { ...ref, position: { number: BigInt(position.number), hash: position.hash } };
};

describe("mpp/session/hedera/stock", () => {
  it("pairingsOf names the stock session for a Hedera session challenge, and refuses one that names a channel", () => {
    expect(pairingsOf(ISSUED)).toEqual(["mpp/session/hedera/stock"]);
    const named = { ...ISSUED, request: request({ ...JSON.parse(Buffer.from(ISSUED.request, "base64url").toString()), methodDetails: { chainId: 296, escrowContract: V.fixed.escrow, channelId: V.HS1.expectChannelId } }) };
    expect(pairingsOf(named)).toEqual({ refused: true, code: "mpp/channel-named" });
    const chain = { ...ISSUED, request: request({ ...JSON.parse(Buffer.from(ISSUED.request, "base64url").toString()), methodDetails: { chainId: 297, escrowContract: V.fixed.escrow } }) };
    expect(pairingsOf(chain)).toEqual({ refused: true, code: "mpp/request-malformed" });
  });

  it("sessionResume reads methodDetails.channelId, lowercase, and null where none is named", () => {
    expect(sessionResume(ISSUED)).toBeNull();
    const r = JSON.parse(Buffer.from(ISSUED.request, "base64url").toString());
    const named = { ...ISSUED, request: request({ ...r, methodDetails: { ...r.methodDetails, channelId: V.HS1.expectChannelId.toUpperCase().replace("0X", "0x") } }) };
    expect(sessionResume(named)).toEqual({ network: "hedera:testnet", channel: V.HS1.expectChannelId.toLowerCase() });
    const bad = { ...ISSUED, request: request({ ...r, methodDetails: { ...r.methodDetails, channelId: "0x12" } }) };
    expect(sessionResume(bad)).toEqual({ refused: true, code: "mpp/request-malformed" });
  });

  const opening = { challenge: PLACED as MppCredential["challenge"], payload: { action: "open", channelId: V.HS3.log.topics[1], txHash: V.HS7.rows[0].reference.transaction, cumulativeAmount: "0", signature: "0x22" } };

  it("bound finds no signed place for H; reference gives the opening's read keys; broadcaster names who sends each action", async () => {
    expect(await sessionHederaStock.bound(opening)).toEqual({ refused: true, code: "mpp/no-signed-place" });
    expect(await sessionHederaStock.reference(opening, PLACED)).toEqual(V.HS7.rows[0].reference);
    expect(await sessionHederaStock.reference({ ...opening, payload: { ...opening.payload, txHash: "0x12" } }, PLACED)).toEqual({
      refused: true,
      code: "mpp/credential-malformed",
    });
    expect(await sessionHederaStock.broadcaster(opening)).toBe("payer");
    expect(await sessionHederaStock.broadcaster({ ...opening, payload: { ...opening.payload, action: "topUp" } })).toBe("payer");
    expect(await sessionHederaStock.broadcaster({ ...opening, payload: { ...opening.payload, action: "voucher" } })).toBe("payee");
    expect(await sessionHederaStock.broadcaster({ ...opening, payload: { ...opening.payload, action: "close" } })).toBe("payee");
    expect(await sessionHederaStock.broadcaster({ ...opening, payload: { ...opening.payload, action: "use" } })).toEqual({
      refused: true,
      code: "mpp/session-action",
    });
    expect(await sessionHederaStock.channel.ref(opening)).toEqual({ network: "hedera:testnet", channel: V.HS3.log.topics[1] });
  });

  // The challenge as issued has neither the id nor the opaque the placed challenge, the one the credential echoes, has.
  it("reference takes the challenge the credential echoes, as placed, and refuses another as the option, the challenge as issued among them", async () => {
    expect(await sessionHederaStock.reference(opening, PLACED)).toEqual(V.HS7.rows[0].reference);
    expect(await sessionHederaStock.reference(opening, ISSUED)).toEqual({ refused: true, code: "mpp/challenge-not-option" });
    const r = JSON.parse(Buffer.from(PLACED.request, "base64url").toString());
    const other = { ...PLACED, request: request({ ...r, recipient: "0x00000000000000000000000000000000000017cf" }) };
    expect(await sessionHederaStock.reference(opening, other)).toEqual({ refused: true, code: "mpp/challenge-not-option" });
    expect(await sessionHederaStock.reference(opening, { realm: ISSUED.realm } as never)).toEqual({
      refused: true,
      code: "mpp/challenge-malformed",
    });
  });

  // read-status rule 4: reference takes the position at issue from the challenge it is given, the seller's, in its
  // opaque, the agreement's bound the opening must come after; an echoed challenge whose opaque differs is refused.
  type PositionRow = { case: string; member?: string; echoed?: string; expect: { position: { number: string; hash: string } | null } | string };
  /** SS1's challenge as placed, its opaque holding `member` as `legalContextPosition` where given, in its RFC 8785 form. */
  const stating = (member: string | undefined): MppChallenge => {
    if (member === undefined) return PLACED;
    const members = { ...JSON.parse(Buffer.from(PLACED.opaque!, "base64url").toString("utf8")), legalContextPosition: member } as Record<string, string>;
    const sorted = Object.fromEntries(Object.entries(members).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return { ...PLACED, opaque: Buffer.from(JSON.stringify(sorted), "utf8").toString("base64url") };
  };
  for (const row of rowsOf(V.HS8.rows as PositionRow[], "mpp-session-hedera-solana-xrpl.json HS8.rows", { exact: 6 })) {
    it(`HS8: ${row.case}`, async () => {
      const ref = await sessionHederaStock.reference({ ...opening, challenge: stating(row.echoed) as MppCredential["challenge"] }, stating(row.member));
      const answer = "refused" in ref ? ref.code : { position: ref.position === undefined ? null : { number: ref.position.number.toString(), hash: ref.position.hash } };
      expect(answer).toEqual(row.expect);
      if (!("refused" in ref) && ref.position !== undefined) expect(ref).toEqual({ ...V.HS7.rows[0].reference, position: ref.position });
    });
  }

  for (const row of rowsOf(V.HS7.rows as Row[], "mpp-session-hedera-solana-xrpl.json HS7.rows")) {
    it(`HS7: ${row.case}`, async () => {
      expect(plain(await hederaStockStatus(refOf(row), readerOf(row), asked))).toEqual(row.expect);
    });
  }

  it("a reader for another network is chain-mismatch, and a query at another mark unparseable, with nothing read", async () => {
    const row = V.HS7.rows[0] as Row;
    expect(await hederaStockStatus(refOf(row), readerOf(row, "hedera:mainnet"), asked)).toEqual({
      state: "unreadable",
      reason: "chain-mismatch",
      foreign: [],
    });
    expect(await hederaStockStatus(refOf(row), readerOf(row), { act: "payment", finality: "latest" } as never)).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });
});
