// The NEAR reader's range read at a height the node gives no block for. nearcore answers `UNKNOWN_BLOCK` for a height
// NEAR produced no block at, for one whose block it pruned and for one it has not reached, under HTTP 422 below its own
// head and under 200 at or above it (2.15.1, chain/jsonrpc/src/lib.rs, handle_unknown_block; recorded on
// rpc.mainnet.near.org, fixtures/near-skipped-block.json). The reader took every 422 for a failure, so a search never
// passed a skipped height: every call answered `transport`. And it told a skipped height by the node's `status` alone,
// so a height one node behind another did not have yet was passed for good, and a payment in it was never found. Now a
// height is skipped only where the next block's header states an earlier one before it (`prev_height`).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { exactNear, type NearCursor, type NearOutcome, type NearReader } from "@integraledger/lcp/near";
import { nearReader } from "../src/modules/near/index.js";

const F = JSON.parse(readFileSync(new URL("./fixtures/near-skipped-block.json", import.meta.url), "utf8"));
const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-near.json", import.meta.url), "utf8"));

let server: Server | undefined;
const stop = async (): Promise<void> => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
};
afterEach(stop);

interface Node {
  /** The earliest and the latest block the node's `status` names, 50 and 1,000 unless given; none where null. */
  earliest?: number | null;
  latest?: number | null;
  /** The heights NEAR produced no block at. */
  skipped?: readonly number[];
  /** The heights whose changes the node answers as one that has not reached them, once each, as a node behind does. */
  behind?: number[];
  /** The heights whose changes the node fails to answer. */
  failing?: readonly number[];
  /** The key changes the blocks hold, by height. */
  changes?: Record<number, unknown[]>;
}

const CHANGE = { cause: { type: "transaction_processing", tx_hash: "T" }, type: "access_key_update", change: { account_id: "payer.testnet", public_key: "ed25519:k", access_key: { nonce: 7 } } };
const READ = { height: 104n, publicKey: "ed25519:k", nonce: 7n, transaction: { hash: "T", signer: "payer.testnet" } };

/** A node over blocks from 1 to `latest`, the answers it gives no block for those recorded on NEAR's own. */
async function node({ earliest = 50, latest = 1_000, skipped = [], behind = [], failing = [], changes = {} }: Node): Promise<string> {
  await stop();
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: { block_id?: number } };
      const send = (status: number, answer: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ ...answer, jsonrpc: "2.0", id }));
      if (method === "status") return send(200, { result: { sync_info: { earliest_block_height: earliest, latest_block_height: latest } } });
      const h = params.block_id!;
      if (method === "EXPERIMENTAL_changes" && failing.includes(h)) return send(500, { error: { name: "INTERNAL_ERROR", cause: { name: "INTERNAL_ERROR" } } });
      const late = method === "EXPERIMENTAL_changes" && behind.includes(h);
      if (late) behind.splice(behind.indexOf(h), 1);
      if (late || earliest === null || h < earliest || (latest !== null && h > latest) || skipped.includes(h)) {
        const below = !late && latest !== null && h < latest;
        return send(below ? F.below.status : F.above.status, below ? F.below.body : F.above.body);
      }
      let before = h - 1;
      while (skipped.includes(before)) before--;
      send(200, { result: method === "block" ? { header: { height: h, prev_height: before } } : { block_hash: "h", changes: changes[h] ?? [] } });
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
const readerOf = async (n: Node) => nearReader("near:testnet", await node(n), performance.now() + 10_000);
const read = async (n: Node, from: bigint, to: bigint) => (await readerOf(n)).accountKeyChanges("payer.testnet", from, to);

describe("the NEAR reader's range read at a height with no block", () => {
  it("passes over the heights NEAR skipped, at the range's start and inside it, with the changes after them", async () => {
    const changes = { 104: [CHANGE] };
    expect(await read({ skipped: [101], changes }, 101n, 105n)).toEqual({ changes: [READ], through: 105n });
    expect(await read({ skipped: [102, 103], changes }, 101n, 105n)).toEqual({ changes: [READ], through: 105n });
    expect(await read({ skipped: [106], changes }, 104n, 110n)).toEqual({ changes: [READ], through: 110n });
  });

  it("reads a height below the node's earliest block, or one where the node names none, as history it does not hold", async () => {
    expect(await read({ earliest: 200 }, 101n, 103n)).toEqual({ history: "missing" });
    expect(await read({ earliest: 200 }, 101n, 300n)).toEqual({ history: "missing" });
    expect(await read({ earliest: null, latest: null }, 101n, 103n)).toEqual({ history: "missing" });
  });

  it("ends the range before a height above the node's latest block, and at the range's start reads it as history the node does not hold", async () => {
    expect(await read({ latest: 102 }, 101n, 105n)).toEqual({ changes: [], through: 102n });
    expect(await read({ latest: 100 }, 101n, 105n)).toEqual({ history: "missing" });
  });

  it("ends the range before a height a node behind another answers no block for, which the next block's header names", async () => {
    expect(await read({ behind: [104], changes: { 104: [CHANGE] } }, 101n, 110n)).toEqual({ changes: [], through: 103n });
    expect(await read({ behind: [104], changes: { 104: [CHANGE] } }, 104n, 110n)).toEqual({ history: "missing" });
  });

  it("keeps what it read before a height the node fails, which rejects at the range's start alone", async () => {
    expect(await read({ failing: [106], changes: { 104: [CHANGE] } }, 101n, 110n)).toEqual({ changes: [READ], through: 105n });
    await expect(read({ failing: [106] }, 106n, 110n)).rejects.toThrow("status 500");
  });
});

describe("lcp's read of a NEAR payment over the reader", () => {
  // The vector file's first read row: the payer's delegate, run by the relayer's transaction T1, its key's change at
  // block 200000010, past the position at issue at 200000000.
  const L = V.read.rows[0].ledger;
  const calls = (a: (Record<string, unknown> | null)[]) => a.map((x) => (x === null ? null : { ...x, gas: BigInt(x["gas"] as string), deposit: BigInt(x["deposit"] as string) }));
  const t1 = L.txs.T1;
  const T1 = {
    status: t1.status,
    transaction: { ...t1.transaction, nonce: BigInt(t1.transaction.nonce), actions: calls(t1.transaction.actions) },
    delegate: { ...t1.delegate, nonce: BigInt(t1.delegate.nonce), maxBlockHeight: BigInt(t1.delegate.maxBlockHeight), actions: calls(t1.delegate.actions) },
    receipts: t1.receipts.map((r: { height: string }) => ({ ...r, height: BigInt(r.height) })),
  } as unknown as NearOutcome;
  const ref = { ...V.V2.expectReference, position: { number: 200000000n, hash: V.read.rows[0].position.hash } };
  const changes = { 200000010: [{ ...CHANGE, cause: { type: "transaction_processing", tx_hash: "T1" }, change: { account_id: L.changes[0].account, public_key: L.changes[0].publicKey, access_key: { nonce: Number(L.changes[0].nonce) } } }] };
  const status = async (n: Node, search?: NearCursor) => {
    const over = await readerOf({ earliest: 199000000, latest: 200000055, changes, ...n });
    const reader: NearReader = {
      network: "near:testnet",
      finalHeight: async () => 200000050n,
      earliestHeight: async () => 199000000n,
      accessKeyNonce: async (_account, _key, finality) => ({ nonce: BigInt(L.changes[0].nonce), blockHeight: finality === "final" ? 200000050n : 200000055n }),
      txStatus: async (hash) => (hash === "T1" ? T1 : null),
      accountKeyChanges: (account, from, to) => over.accountKeyChanges(account, from, to),
    };
    return exactNear.status(ref, reader, { act: "payment", finality: "final", ...(search === undefined ? {} : { search }) });
  };

  it("settles a payment before a height NEAR skipped, and one after it", async () => {
    expect(await status({ skipped: [200000005] })).toMatchObject({ state: "settled", transaction: "T1" });
    expect(await status({ skipped: [200000020] })).toMatchObject({ state: "settled", transaction: "T1" });
  });

  it("settles at a later call a payment in a block the node asked was behind", async () => {
    const first = await status({ behind: [200000010] });
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { height: 200000009n } });
    expect(await status({}, (first as { search: NearCursor }).search)).toMatchObject({ state: "settled", transaction: "T1" });
  });
});

describe("the NEAR reader's earliest block", () => {
  // lcp starts a read with no position at the earliest block the node holds: NEAR has no block at height 0.
  it("gives the earliest block the node's status names, and null where it names none", async () => {
    expect(await (await readerOf({})).earliestHeight()).toBe(50n);
    expect(await (await readerOf({ earliest: null })).earliestHeight()).toBeNull();
  });
});
