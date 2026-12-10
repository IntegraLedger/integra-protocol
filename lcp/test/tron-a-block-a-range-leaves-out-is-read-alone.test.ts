// A block the Tron search's range leaves out, from a node that names no head (the profile
// x402-exact-tron-lcp-trc20-memo, rule 8, The search for H; read-status rule 19). A range answer that lists fewer blocks
// than asked leaves out the blocks after its last. The reader names the node's latest block at the level, read before
// the range, or none where it cannot read it. A head named below the block is the node's own statement that it is
// behind: history-gap. A node that names none shows nothing of where it stands, so the block is read alone by
// getblockbynum, which answers the block or {}, java-tron's answer for a block the node does not hold at that level.
// The read presumed a lag where the node named no head, and ended the search history-gap without asking the node for
// the block.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTronMemo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const AFTER = 86542790n;
const SOLID = 86542795n;
const HEAD = 86542797n;
// The first block the solidified level's ranges leave out.
const LEFT_OUT = 86542793n;
// Past the presented transaction's expiration by more than two slots, so that only a failed answer is left to decide.
const NOW = 1790300730000n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * A node whose blocks hold no transaction, each linked to the one before it. A range at the solidified level leaves out
 * every block from `LEFT_OUT` on and names no head; a range at the full node's head answers whole, naming its head.
 * A block read alone answers that block, or, where `alone` is `{}`, java-tron's `{}` from `LEFT_OUT` on. The presented
 * transaction is found at neither level. Records each block read.
 */
function nodeWith(alone: "block" | "{}"): { reader: TronReader; calls: string[] } {
  const calls: string[] = [];
  const top = { solid: SOLID, head: HEAD };
  const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: [] });
  const reader: TronReader = {
    network: REF.network,
    info: async () => ({ notFound: true, timestamp: NOW }),
    transaction: async () => null,
    now: async (level: TronLevel) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
    blocks: async (start, end, level) => {
      calls.push(`blocks ${level} ${start}`);
      const blocks = [];
      for (let n = start; n < end && n <= top[level] && (level === "head" || n < LEFT_OUT); n++) blocks.push(block(n));
      return { head: level === "head" ? HEAD : null, blocks };
    },
    block: async (n, level) => {
      calls.push(`block ${level} ${n}`);
      if (alone === "{}" && n >= LEFT_OUT) return { block: null };
      return { block: n <= top[level] ? block(n) : null };
    },
  };
  return { reader, calls };
}

const Q = { act: "payment", finality: "solidified" } as const;
/** The reference with the position at issue its option states: block `AFTER` and its `blockID`, with no 0x. */
const AT: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };
const AT_92 = { number: LEFT_OUT - 1n, blockId: blockId(LEFT_OUT - 1n) };

describe("a block a Tron range leaves out, from a node that names no head, is read alone", () => {
  it("answered by getblockbynum, the search reads on past it, from the position given and from the block before it", async () => {
    for (const search of [undefined, AT_92]) {
      const { reader, calls } = nodeWith("block");
      const got = await exactTronMemo.status(AT, reader, { ...Q, ...(search === undefined ? {} : { search }) });
      // Soft, so that a run reports the answer and the reads of each call. The range was asked under /walletsolidity,
      // and the block it left out read alone.
      const first = search === undefined ? AFTER + 1n : LEFT_OUT;
      expect.soft(calls).toContain(`blocks solid ${first}`);
      expect.soft(calls).toContain(`block solid ${LEFT_OUT}`);
      // Read to the head, the search proves no absence (the profile's rule 8, What the search proves).
      expect.soft([search?.number, plain(got)]).toEqual([
        search?.number,
        { state: "pending", reason: "absence-unproven", rangeLeft: false, search: { number: SOLID.toString(), blockId: blockId(SOLID) }, foreign: [] },
      ]);
    }
  });

  it("answered {} by getblockbynum, the node shows it lacks the block: history-gap, unreadable at the call that begins there", async () => {
    const moved = nodeWith("{}");
    const first = await exactTronMemo.status(AT, moved.reader, Q);
    // Soft, so that a run reports the answer and the reads of each call.
    expect.soft(moved.calls).toContain(`blocks solid ${AFTER + 1n}`);
    expect.soft(moved.calls).toContain(`block solid ${LEFT_OUT}`);
    // The call read 86542791 and 86542792 before it: the search moved on, held at the last block linked.
    expect.soft(plain(first)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { number: AT_92.number.toString(), blockId: AT_92.blockId },
      foreign: [],
    });
    const begins = nodeWith("{}");
    const at = await exactTronMemo.status(AT, begins.reader, { ...Q, search: AT_92 });
    expect.soft(begins.calls).toContain(`blocks solid ${LEFT_OUT}`);
    expect.soft(begins.calls).toContain(`block solid ${LEFT_OUT}`);
    expect.soft(at).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
