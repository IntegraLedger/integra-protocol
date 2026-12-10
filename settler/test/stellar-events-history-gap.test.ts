// lcp's Stellar search over the settler's reader (`stellarNode(...).reader`, modules/stellar/node.ts) where the RPC does
// not hold the ledger the search starts from. Stellar RPC refuses such a `getEvents`, naming the range it holds; the
// refusal here is the one a testnet RPC gave to `getEvents` from ledger 4800406.
import { PASSPHRASE, stellarLocate } from "@integraledger/lcp/stellar";
import { afterEach, describe, expect, it } from "vitest";
import { stellarNode } from "../src/modules/stellar/node.js";
import { stub, type Stub } from "./support.js";

const BUYER = "GD6RCYQQTZ3YYHZJEUZ7GAN5PQESZCTIBJVWGJEPEUHW2ODTBKDS4EEI";
const REFUSAL = { code: -32600, message: "startLedger must be within the ledger range: 4803383 - 6012982" };

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

async function refusing(): Promise<Stub> {
  node = await stub((_p, body) => {
    const { method } = body as { method: string };
    if (method === "getNetwork") return { jsonrpc: "2.0", id: 1, result: { passphrase: PASSPHRASE["stellar:testnet"] } };
    if (method === "getLatestLedger") return { jsonrpc: "2.0", id: 1, result: { id: "", protocolVersion: 23, sequence: 6012982 } };
    return { jsonrpc: "2.0", id: 1, error: REFUSAL };
  });
  return node;
}

describe("Stellar: a node that does not hold the start of the search", () => {
  it("the RPC's refusal of a startLedger below its oldest ledger is a history gap, not a transport failure", async () => {
    const rpc = await refusing();
    const s = await stellarLocate({ network: "stellar:testnet", buyer: BUYER, fromLedger: 4800406 }, stellarNode(rpc.url).reader(performance.now() + 10_000));
    expect(s).toEqual({ unreadable: "history-gap" });
  });

  it("a start above the RPC's latest ledger (a node behind) reads nothing and gives no position, asking no events", async () => {
    // The node has not closed the ledger the search starts from: it has not reached the range the search is to read,
    // which is no history it lacks (read-status rule 18), so the search reads nothing, is not read through and gives no
    // position, and lcp's read answers pending, search-incomplete, with range left.
    const rpc = await refusing();
    const s = await stellarLocate({ network: "stellar:testnet", buyer: BUYER, fromLedger: 6012990 }, stellarNode(rpc.url).reader(performance.now() + 10_000));
    expect(s).toEqual({ candidates: [], undecoded: [], through: false, latest: 6012982 });
    expect(rpc.calls.filter((c) => (c.body as { method: string }).method === "getEvents")).toEqual([]);
  });
});
