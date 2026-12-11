// The position at issue of a Tron read, held to the chain by its block's blockID (the profile
// x402-exact-tron-lcp-trc20-memo, rule 8, Absence and the history; read-status rules 4, 18 and 19). The vector file's
// rows hold the mismatch of a search; these hold what its rows cannot say: a lookup that fails at the same call, a read
// of the position's block that fails beside a transaction a lookup found, and a search position given with no position
// at issue, whose read states no absence a position would prove, and needs no node declared to hold the whole history.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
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
/** The reference whose option states the block `AFTER` by its own `blockID`, and by that `blockID` with its last digit changed. */
const HELD: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };
const OTHER: TronRef = { ...REF, position: { number: AFTER, hash: `${blockId(AFTER).slice(2, -1)}c` } };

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

describe("a Tron position at issue the node's chain holds under another blockID", () => {
  it("is position-mismatch where a lookup fails at the same call, the fault no call can pass", async () => {
    expect(await exactTronMemo.status(OTHER, nodeWith(down), Q)).toEqual(unreadable("position-mismatch"));
    // The position the chain holds: the lookup's own reason.
    expect(await exactTronMemo.status(HELD, nodeWith(down), Q)).toEqual(unreadable("transport"));
  });
});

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
