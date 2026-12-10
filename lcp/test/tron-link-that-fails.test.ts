// A link of the Tron search that does not hold (the profile x402-exact-tron-lcp-trc20-memo, rule 8; read-status rule
// 19). At or below the solidified head, which java-tron never leaves for another fork, a block that does not name the
// block before it is a fault: it ended the search, which a call past the position it began from holds at the last block
// linked, and a call that begins at it answers unreadable by its reason, history-gap, never pending for ever. Above the
// solidified head it is a fork the node has not yet resolved, which clears: the search is held at the solidified head,
// never unreadable. A position above the node's own solidified head is a node behind, which does not hold what the
// read asks: at the call that begins there, unreadable history-gap, never pending for ever.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTronMemo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const AFTER = 86542790n;
const SOLID = 86542795n;
const HEAD = 86542797n;
// Past the presented transaction's expiration by more than two slots, so that only a failed answer is left to decide.
const NOW = 1790300730000n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * A node whose blocks hold no transaction, each linked to the one before it, but the block `broken`, whose parentHash
 * names no block, at every call: a fault, or a fork, that never clears. Records the first block of each range it is
 * asked for, by level.
 */
function nodeWith(broken: bigint, solid = SOLID): { reader: TronReader; asked: string[] } {
  const asked: string[] = [];
  const top = { solid, head: HEAD };
  const block = (n: bigint) => ({
    blockId: blockId(n),
    number: n,
    parentHash: n === broken ? (`0x${"cd".repeat(32)}` as const) : blockId(n - 1n),
    transactions: [],
  });
  const reader: TronReader = {
    network: REF.network,
    info: async () => ({ notFound: true, timestamp: NOW }),
    transaction: async () => null,
    now: async (level: TronLevel) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
    blocks: async (start, end, level) => {
      asked.push(`${level} ${start}`);
      const blocks = [];
      for (let n = start; n < end && n <= top[level]; n++) blocks.push(block(n));
      return { head: top[level], blocks };
    },
    block: async (n, level) => ({ block: n <= top[level] ? block(n) : null }),
  };
  return { reader, asked };
}

const Q = { act: "payment", finality: "solidified" } as const;
/** The reference with the position at issue its option states: block `AFTER` and its `blockID`, with no 0x. */
const AT: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };

describe("a Tron link that fails at or below the solidified head is a fault no call passes", () => {
  it("is held at the last block linked where the search moved on, and unreadable history-gap at the call that begins there", async () => {
    const first = nodeWith(86542793n);
    const moved = await exactTronMemo.status(AT, first.reader, Q);
    // The call read 86542791 and 86542792 under /walletsolidity, then met 86542793, which names no block before it.
    expect(first.asked).toEqual([`solid ${AFTER + 1n}`]);
    expect(plain(moved)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { number: "86542792", blockId: blockId(86542792n) },
      foreign: [],
    });
    const second = nodeWith(86542793n);
    const at = await exactTronMemo.status(AT, second.reader, { ...Q, search: { number: 86542792n, blockId: blockId(86542792n) } });
    expect(second.asked).toEqual(["solid 86542793"]);
    expect(at).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});

describe("a Tron link that fails above the solidified head is a fork, which clears", () => {
  it("holds the search at the solidified head, never unreadable, on every call it meets the fork", async () => {
    for (const search of [undefined, { number: SOLID, blockId: blockId(SOLID) }]) {
      const node = nodeWith(HEAD);
      const got = await exactTronMemo.status(AT, node.reader, { ...Q, ...(search === undefined ? {} : { search }) });
      // The call read under /wallet past the solidified head, and met the head block that names no block before it.
      expect(node.asked).toContain(`head ${SOLID + 1n}`);
      expect(plain(got)).toEqual({
        state: "pending",
        reason: "search-incomplete",
        rangeLeft: true,
        search: { number: SOLID.toString(), blockId: blockId(SOLID) },
        foreign: [],
      });
    }
  });
});

describe("a Tron search position above the node's own solidified head is a node behind", () => {
  it("is unreadable history-gap at the call that begins there, never pending with no position", async () => {
    const node = nodeWith(0n, SOLID - 2n);
    const given = { number: SOLID, blockId: blockId(SOLID) };
    const got = await exactTronMemo.status(AT, node.reader, { ...Q, search: given });
    // The node's solidified head, 86542793, is below the position given: it reads no block.
    expect(node.asked).toEqual([]);
    expect(got).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
