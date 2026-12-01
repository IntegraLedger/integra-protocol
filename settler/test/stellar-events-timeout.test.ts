// The settler's Stellar reader (`stellarNode(...).reader`, modules/stellar/node.ts): how long one `getEvents` call may
// take. Stellar RPC scans up to 10,000 ledgers per call, and on mainnet one call from a ledger days back often took
// longer than 5 s. The answer the node gives here is a page recorded from a testnet RPC: `getEvents` from ledger 5775416
// for the buyer below, empty, with the cursor of the last ledger it scanned.
import { transferEventTopics } from "@integraledger/lcp/stellar";
import { afterEach, describe, expect, it } from "vitest";
import { stellarNode } from "../src/modules/stellar/node.js";
import { stub, type Stub } from "./support.js";

const BUYER = "GD6RCYQQTZ3YYHZJEUZ7GAN5PQESZCTIBJVWGJEPEUHW2ODTBKDS4EEI";
const PAGE = { events: [], cursor: "0024848172513755135-4294967295", latestLedger: 6014631, oldestLedger: 4805032, latestLedgerCloseTime: "1796096801", oldestLedgerCloseTime: "1790048747" };
const topics = transferEventTopics(BUYER) as string[][];

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** A node that answers `getEvents` with the recorded page after `ms`. */
async function slow(ms: number): Promise<Stub> {
  node = await stub(async () => {
    await new Promise((r) => setTimeout(r, ms));
    return { jsonrpc: "2.0", id: 1, result: PAGE };
  });
  return node;
}

describe("Stellar: getEvents is bounded by the read's deadline, not a fixed 5 s per call", () => {
  it("a getEvents answer that takes 5.5 s is read within a 10 s deadline", async () => {
    const rpc = await slow(5_500);
    const page = await stellarNode(rpc.url).reader(performance.now() + 10_000).events({ fromLedger: 5775416, toLedger: 6012738, topics });
    expect(page.events).toEqual([]);
    expect(page.oldestLedger).toBe(PAGE.oldestLedger);
  }, 15_000);

  it("the read's deadline still bounds it", async () => {
    const rpc = await slow(2_000);
    const read = stellarNode(rpc.url).reader(performance.now() + 500).events({ fromLedger: 5775416, toLedger: 6012738, topics });
    await expect(read).rejects.toMatchObject({ code: "timeout" });
  });

  it("a configured limit per getEvents call still bounds it", async () => {
    const rpc = await slow(2_000);
    const read = stellarNode(rpc.url, { eventsTimeoutMs: 500 }).reader(performance.now() + 10_000).events({ fromLedger: 5775416, toLedger: 6012738, topics });
    await expect(read).rejects.toMatchObject({ code: "timeout" });
  });
});
