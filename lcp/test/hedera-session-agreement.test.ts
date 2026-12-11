// What the Hedera stock session's read holds a stated agreement to (the profile mpp/session/hedera-solana-xrpl, clause
// 5), over mpp-session-hedera-solana-xrpl.json's opening and its opener's transfer carrying H: the id in the spelling an
// x402 receipt carries, a block above the head, history the relay or the mirror lacks, and a hash out of form.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sessionHederaStock, type HederaStockReader, type HederaStockRef } from "../src/hedera-session.js";

const V = JSON.parse(readFileSync(new URL("../vectors/mpp-session-hedera-solana-xrpl.json", import.meta.url), "utf8"));
const ROW = V.HS7.rows.find((r: { case: string }) => r.case.startsWith("the agreement's own transaction, a transfer of the opener's"));
const OPENED = BigInt(ROW.relay.receipt.blockNumber);
const HEAD = BigInt(ROW.relay.head);
const HASH = `0x${"ab".repeat(48)}` as const;

async function read(agreement: HederaStockRef["agreement"], over: Partial<HederaStockReader> = {}, issued?: bigint) {
  const ref = { ...ROW.reference, agreement, h: V.fixed.H, ...(issued === undefined ? {} : { position: { number: issued, hash: HASH } }) };
  const reader: HederaStockReader = {
    network: "hedera:testnet",
    blockNumber: async () => HEAD,
    receipt: async (tx) => ({ ...ROW.relay.receipt, transactionHash: tx, blockNumber: OPENED }),
    transaction: async () => null,
    account: async (address) => ROW.mirror.accounts[address.toLowerCase()] ?? null,
    contractResult: async () => null,
    oldestBlock: async () => 1n,
    transactions: async (id) => (id === ROW.agreement.transaction ? ROW.mirror.agreed : null),
    blockOf: async () => BigInt(ROW.mirror.agreedBlock),
    blockHash: async () => HASH,
    ...over,
  };
  return sessionHederaStock.status(ref, reader, { act: "payment", finality: "finalized" });
}

describe("mpp/session/hedera/stock: the agreement a challenge states", () => {
  const own = ROW.agreement as { transaction: string };
  const at = (number: bigint) => ({ position: { number, hash: HASH } });
  const unshown = { state: "pending", reason: "agreement-unshown", transaction: ROW.reference.transaction };
  const gap = { state: "unreadable", reason: "history-gap", foreign: [] };

  it("its transaction's id, as the Mirror Node spells it or as an x402 receipt does: settled", async () => {
    const [account, seconds, nanos] = own.transaction.split("-");
    expect(await read(own)).toMatchObject({ state: "settled" });
    expect(await read({ transaction: `${account}@${seconds}.${nanos}` })).toMatchObject({ state: "settled" });
    // A receipt writes the nanoseconds as a number, which the mirror pads on the left to nine digits: `.5` is five.
    const five: HederaStockReader["transactions"] = async (id) => (id === `${account}-${seconds}-000000005` ? ROW.mirror.agreed : null);
    expect(await read({ transaction: `${account}@${seconds}.5` }, { transactions: five })).toMatchObject({ state: "settled" });
  });

  it("its transaction in a block above the head the read reached: agreement-unshown", async () => {
    expect(await read(own, { blockOf: async () => HEAD + 1n })).toMatchObject(unshown);
  });

  it("a transaction the mirror holds no record of, or a block the relay does not serve: history-gap where it lacks that history", async () => {
    const none = async () => null;
    expect(await read(own, { transactions: none, oldestBlock: async () => 900n }, 500n)).toEqual(gap);
    expect(await read(own, { transactions: none, oldestBlock: async () => 900n }, 899n)).toMatchObject(unshown);
    expect(await read(own, { transactions: none, oldestBlock: async () => "archival" }, 500n)).toMatchObject(unshown);
    expect(await read(at(OPENED - 1n), { blockHash: none })).toEqual(gap);
  });

  it("a block's hash out of the relay's form: unparseable, never position-mismatch", async () => {
    for (const hash of ["0xab", HASH.slice(0, 60), `0x${"zz".repeat(32)}`]) {
      expect(await read(at(OPENED - 1n), { blockHash: async () => hash as `0x${string}` })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
    expect(await read(at(OPENED - 1n), { blockHash: async () => HASH.slice(0, 66) as `0x${string}` })).toMatchObject({ state: "settled" });
  });
});
