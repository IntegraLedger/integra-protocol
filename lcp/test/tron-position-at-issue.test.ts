// What a Tron read rests on the block at the position at issue (the profile x402-exact-tron-lcp-trc20-memo, rule 8,
// Absence and the history; read-status rules 4, 18 and 19): the search that begins there links its first block to it,
// and nothing else does. A search resumed from a search position read that block at every call, so a node that no longer
// held it failed every call, `history-gap`, though it held every block the search still needed, and a payment landed
// in one of them was never found. With them: a read of that block that fails beside a transaction a lookup found, and a
// search position given with no position at issue, whose read states no absence a position would prove.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hash } from "../src/core.js";
import { ReaderError } from "../src/evm.js";
import { exactTronMemo, type TronInfo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const AFTER = 86542800n;
const SOLID = 86542803n;
// The presented transaction's expiration is 1790300724000: a solidified head two slots (6,000 ms) past it is the lapse.
const LAPSED = 1790300730000n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const Q = { act: "payment", finality: "solidified" } as const;
const unreadable = (reason: string) => ({ state: "unreadable", reason, foreign: [] });
/** The reference whose option states the block `AFTER`. */
const HELD: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };

/**
 * A node whose solidified head and full node's head are both `SOLID`, past the lapse, whose blocks hold no transaction,
 * each linked to the one before it. `info` answers each lookup of the presented transaction.
 */
function nodeWith(info: (level: TronLevel) => TronInfo | { notFound: true; timestamp: bigint | null }, block?: () => never): TronReader {
  const blockOf = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: [] });
  return {
    network: REF.network,
    info: async (_txid, level) => info(level),
    transaction: async () => null,
    now: async () => ({ number: SOLID, blockId: blockId(SOLID), timestamp: LAPSED }),
    blocks: async (start, end) => {
      const blocks = [];
      for (let n = start; n < end && n <= SOLID; n++) blocks.push(blockOf(n));
      return { head: SOLID, blocks };
    },
    block: async (n) => (block === undefined ? { block: n <= SOLID ? blockOf(n) : null } : block()),
  };
}
const nowhere = () => ({ notFound: true as const, timestamp: LAPSED });
const down = (): never => {
  throw new ReaderError("transport", "rate limited");
};

describe("a read of the block at the position at issue that fails", () => {
  it("keeps the transaction a lookup found: below-mark, naming it, never hidden by the failure", async () => {
    const found: TronInfo = { blockNumber: SOLID + 1n, result: "SUCCESS", logs: V.V4.status[0].solid.logs };
    const node = nodeWith((level) => (level === "head" ? found : nowhere()), down);
    expect(await exactTronMemo.status(HELD, node, Q)).toMatchObject({ state: "pending", reason: "below-mark", transaction: REF.txid });
    expect(await exactTronMemo.status(HELD, nodeWith(nowhere, down), Q)).toEqual(unreadable("transport"));
  });
});

describe("a search position given with no position at issue", () => {
  const search = { number: AFTER, blockId: blockId(AFTER) };
  const unproven = { state: "pending", reason: "absence-unproven", search: { number: SOLID.toString(), blockId: blockId(SOLID) }, rangeLeft: false, foreign: [] };
  it("resumes the search from it, on a node that declares no history, and states no absence but as unproven", async () => {
    expect(plain(await exactTronMemo.status(REF, nodeWith(nowhere), { ...Q, search }))).toEqual(unproven);
  });
  it("is absence-unproven where the lookups name no time, never not-found", async () => {
    expect(plain(await exactTronMemo.status(REF, nodeWith(() => ({ notFound: true, timestamp: null })), { ...Q, search }))).toEqual(unproven);
  });
});

describe("a search resumed on a node that no longer holds the block at the position at issue", () => {
  const RETRY: string = V.V5.transactions.resigned;
  const START = 86542790n;
  const STATED: TronRef = { ...REF, position: { number: START, hash: blockId(START).slice(2) } };
  /** A node whose heads are `top`, holding no block below `oldest`, the retry in block `retryAt` and the id found, reverted, in `idAt`, where given. */
  const node = (top: bigint, oldest: bigint, retryAt?: bigint, idAt?: bigint): TronReader => {
    const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: n === retryAt ? [RETRY] : [] });
    const timestamp = LAPSED + (top - START) * 3000n;
    return {
      network: REF.network,
      info: async (txid) => {
        if (retryAt !== undefined && txid === (await hash(Uint8Array.from(Buffer.from(RETRY, "hex"))))) return { blockNumber: retryAt, result: "SUCCESS", logs: V.V5.status[1].receipts.resigned.logs };
        if (txid === REF.txid && idAt !== undefined) return { blockNumber: idAt, result: "REVERT", logs: [] };
        return { notFound: true, timestamp };
      },
      transaction: async () => null,
      now: async () => ({ number: top, blockId: blockId(top), timestamp }),
      blocks: async (start, end) => {
        const blocks = [];
        for (let n = start < oldest ? oldest : start; n < end && n <= top; n++) blocks.push(block(n));
        return { head: top, blocks };
      },
      block: async (n) => ({ block: n <= top && n >= oldest ? block(n) : null }),
    };
  };
  it.each([
    ["the id not found", undefined],
    ["the id found, failed", START + 2n],
  ])("%s: the search reads on, and the payer's retry settles", async (_, idAt) => {
    const first = await exactTronMemo.status(STATED, node(START + 10n, 0n, undefined, idAt), Q);
    expect(plain(first)).toMatchObject({ state: "pending", search: { number: (START + 10n).toString() } });
    // The node keeps its last 20 blocks: the position's is gone, and block START + 11, which the search reads next, is not.
    const pruned = node(START + 25n, START + 5n, START + 12n, idAt);
    const search = (first as { search: { number: bigint; blockId: `0x${string}` } }).search;
    expect(plain(await exactTronMemo.status(STATED, pruned, { ...Q, search }))).toMatchObject({ state: "settled", presented: "no", position: (START + 12n).toString() });
  });
});
