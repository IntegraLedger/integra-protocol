// The settler's Stellar reader (`stellarNode(...).reader`, modules/stellar/node.ts): the hash of a closed ledger, by which
// lcp holds the position at issue to the ledger, from `getLedgers`. The answer is the one soroban-testnet.stellar.org
// (Stellar RPC 30.0.1) gave on 2026-12-11 for ledger 6185000, its `headerXdr` and `metadataXdr` left out; the refusal the
// one a public network RPC of the same version gave for ledger 5.
import { afterEach, describe, expect, it } from "vitest";
import { stellarNode } from "../src/modules/stellar/node.js";
import { stub, type Stub } from "./support.js";

const ANSWER = {
  ledgers: [{ hash: "611f6592e15ab0bf8aae0ab2babff755ab7b5313e1d018a7644537a4d7bd77ed", sequence: 6185000, ledgerCloseTime: "1796948651" }],
  latestLedger: 6185287,
  latestLedgerCloseTime: 1796950086,
  oldestLedger: 6064328,
  oldestLedgerCloseTime: 1796345287,
  cursor: "6185000",
};
const REFUSAL = { code: -32600, message: "start ledger (5) must be between the oldest ledger: 65810805 and the latest ledger: 65931764 for this rpc instance" };

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});
async function hashOf(sequence: number, answer: Record<string, unknown>): Promise<string | null> {
  node = await stub(() => ({ jsonrpc: "2.0", id: 1, ...answer }));
  return stellarNode(node.url).reader(performance.now() + 10_000).ledgerHash(sequence);
}

describe("Stellar: the hash of a closed ledger", () => {
  it("is the hash getLedgers answers for that ledger alone", async () => {
    expect(await hashOf(6185000, { result: ANSWER })).toBe(ANSWER.ledgers[0]!.hash);
    expect(node!.calls.map((c) => c.body)).toMatchObject([{ method: "getLedgers", params: { startLedger: 6185000, pagination: { limit: 1 } } }]);
  });

  it("is none where the RPC does not hold the ledger", async () => {
    expect(await hashOf(5, { error: REFUSAL })).toBeNull();
  });

  it("fails on any other refusal, and on another ledger's answer", async () => {
    await expect(hashOf(6185000, { error: { code: -32603, message: "error fetching ledgers from db: closed" } })).rejects.toThrow();
    await node!.close();
    await expect(hashOf(6185001, { result: ANSWER })).rejects.toThrow();
  });
});
