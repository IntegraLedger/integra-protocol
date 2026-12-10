// The NEAR reader's range read at a height NEAR produced no block at. The RPC answers `UNKNOWN_BLOCK` for such a height
// as it does for a block it pruned, and lcp's NEAR search resumes at the height after the one it read last, which can be
// one: read as history the node does not hold, a search held there answered `history-gap` on every call. It answers
// `UNKNOWN_BLOCK` too for a height above its own head, as a node behind the head the read has seen does: read as a height
// NEAR skipped, the range came back empty above that head without saying so.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { nearReader } from "../src/modules/near/index.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

/**
 * An RPC node whose `status` names `earliest` as its earliest block and `latest` as its latest (none where null),
 * holding no block below the one nor above the other nor at the heights `skipped`, and no access-key change in any block
 * it holds.
 */
async function node(earliest: number | null, skipped: readonly number[], latest: number | null = 1_000): Promise<string> {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: { block_id?: number } };
      const unknown = { error: { name: "HANDLER_ERROR", cause: { name: "UNKNOWN_BLOCK", info: {} } } };
      const held = (h: number) => earliest !== null && h >= earliest && (latest === null || h <= latest) && !skipped.includes(h);
      const answer =
        method === "status"
          ? { result: { sync_info: { earliest_block_height: earliest, latest_block_height: latest } } }
          : method === "EXPERIMENTAL_changes"
            ? held(params.block_id!)
              ? { result: { block_hash: "h", changes: [] } }
              : unknown
            : { error: { name: "REQUEST_VALIDATION_ERROR", cause: { name: "METHOD_NOT_FOUND" } } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("the NEAR reader's range read at a height with no block", () => {
  it("reads a height NEAR skipped at the range's start as one holding no change, and reads on", async () => {
    const reader = nearReader("near:testnet", await node(50, [101]), performance.now() + 10_000);
    expect(await reader.accountKeyChanges("payer.testnet", 101n, 103n)).toEqual({ changes: [], through: 103n });
  });

  it("reads a height below the node's earliest block, or one where the node names none, as history it does not hold", async () => {
    const below = nearReader("near:testnet", await node(200, []), performance.now() + 10_000);
    expect(await below.accountKeyChanges("payer.testnet", 101n, 103n)).toEqual({ history: "missing" });
    await new Promise<void>((done) => server!.close(() => done()));
    const unnamed = nearReader("near:testnet", await node(null, []), performance.now() + 10_000);
    expect(await unnamed.accountKeyChanges("payer.testnet", 101n, 103n)).toEqual({ history: "missing" });
  });

  it("ends the range before a height above the node's latest block, and at the range's start reads it as history the node does not hold", async () => {
    const behind = nearReader("near:testnet", await node(50, [], 102), performance.now() + 10_000);
    expect(await behind.accountKeyChanges("payer.testnet", 101n, 105n)).toEqual({ changes: [], through: 102n });
    await new Promise<void>((done) => server!.close(() => done()));
    const below = nearReader("near:testnet", await node(50, [], 100), performance.now() + 10_000);
    expect(await below.accountKeyChanges("payer.testnet", 101n, 105n)).toEqual({ history: "missing" });
  });
});

describe("the NEAR reader's earliest block", () => {
  // lcp starts a read with no position at the earliest block the node holds: NEAR has no block at height 0.
  it("gives the earliest block the node's status names, and null where it names none", async () => {
    const held = nearReader("near:testnet", await node(50, []), performance.now() + 10_000);
    expect(await held.earliestHeight()).toBe(50n);
    await new Promise<void>((done) => server!.close(() => done()));
    const unnamed = nearReader("near:testnet", await node(null, []), performance.now() + 10_000);
    expect(await unnamed.earliestHeight()).toBeNull();
  });
});
