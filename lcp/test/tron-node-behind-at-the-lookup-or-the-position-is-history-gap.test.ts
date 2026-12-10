// The Tron read's lookups of the presented transaction and its read of the block at the position given, from a node
// that shows it does not hold what the read asks (the profile x402-exact-tron-lcp-trc20-memo, rule 8, Absence and the
// history; read-status rule 19). A lookup that finds nothing names its node's latest block time at its level, read from
// that node before it: one below the solidified head read first places the node behind the head the read asks the
// lookup to cover. java-tron's getblockbynum answers {} for a block the node does not hold at the level it reads
// (GetBlockByNumServlet, Wallet.getBlockByNum), whatever its latest block. Either ends the read where the call begins,
// unreadable, history-gap: the read held them pending with no reason and no position, for ever while the node stayed
// behind. A lookup that names no time shows nothing of where its node stands: it is no node shown behind, and reads no
// value at its level, so where the solidified lookup names a time at or past that head and only the head's names none,
// the value read at the final mark still answers past the lapse, through the search.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTronMemo, type TronInfo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const AFTER = 86542800n;
const SOLID = 86542801n;
// The presented transaction's expiration is 1790300724000: a solidified head two slots (6,000 ms) past it is the lapse.
const LAPSED = 1790300730000n;
const LIVE = 1790300729999n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const GAP = { state: "unreadable", reason: "history-gap", foreign: [] };

/**
 * A node whose solidified head and full node's head are both `SOLID`, at `time`, whose blocks hold no transaction, each
 * linked to the one before it. A lookup of the presented transaction answers `found` at the solidified level where
 * given, and otherwise finds nothing, naming the time `named` gives its level. The block at the position given is
 * answered `{}` where `position` says so, naming the node's head below it or naming none. Records each call.
 */
function nodeWith(o: {
  time: bigint;
  named: Record<TronLevel, bigint | null>;
  position?: "below" | "unnamed";
  found?: TronInfo;
}): { reader: TronReader; calls: string[] } {
  const calls: string[] = [];
  const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: [] });
  const reader: TronReader = {
    network: REF.network,
    info: async (txid, level) => {
      calls.push(`info ${level} ${txid}`);
      if (o.found !== undefined && level === "solid") return o.found;
      return { notFound: true, timestamp: o.named[level] };
    },
    transaction: async () => null,
    now: async (level) => {
      calls.push(`now ${level}`);
      return { number: SOLID, blockId: blockId(SOLID), timestamp: o.time };
    },
    blocks: async (start, end, level) => {
      calls.push(`blocks ${level} ${start}`);
      const blocks = [];
      for (let n = start; n < end && n <= SOLID; n++) blocks.push(block(n));
      return { head: SOLID, blocks };
    },
    block: async (n, level) => {
      calls.push(`block ${level} ${n}`);
      if (n === AFTER && o.position === "below") return { head: AFTER - 1n, block: null } as never;
      if (n === AFTER && o.position === "unnamed") return { head: null, block: null } as never;
      return { head: SOLID, block: n <= SOLID ? block(n) : null } as never;
    },
  };
  return { reader, calls };
}

const Q = { act: "payment", finality: "solidified" } as const;
/** The reference with the position at issue its option states: block `AFTER` and its `blockID`, with no 0x. */
const AT: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };

describe("a Tron lookup of the presented transaction from a node shown behind the solidified head read first", () => {
  it("is unreadable history-gap at either level, before the lapse and past it, never pending for ever", async () => {
    for (const time of [LIVE, LAPSED]) {
      for (const behind of ["solid", "head"] as const) {
        const named = { solid: time, head: time, [behind]: time - 3000n };
        const { reader, calls } = nodeWith({ time, named });
        const got = await exactTronMemo.status(AT, reader, Q);
        // The solidified head was read first, then the presented transaction looked up at each level.
        expect(calls.slice(0, 3)).toEqual(["now solid", `info solid ${REF.txid}`, `info head ${REF.txid}`]);
        expect([time, behind, got]).toEqual([time, behind, GAP]);
      }
    }
  });
});

describe("a Tron lookup that names no time shows nothing of where its node stands", () => {
  it("at the head alone, past the lapse, leaves the value read at the final mark, which answers through the search", async () => {
    const { reader, calls } = nodeWith({ time: LAPSED, named: { solid: LAPSED, head: null } });
    const got = await exactTronMemo.status(AT, reader, Q);
    // The block at the position given was read, and the search read the block after it under /walletsolidity.
    expect(calls).toContain(`block solid ${AFTER}`);
    expect(calls).toContain(`blocks solid ${AFTER + 1n}`);
    // Read to its end, the search proves no absence (the profile's rule 8, What the search proves): absence-unproven.
    expect(plain(got)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { number: SOLID.toString(), blockId: blockId(SOLID) },
      foreign: [],
    });
  });
});

describe("the block at the position given, answered {} by java-tron, is a block the node does not hold", () => {
  it("from a node that names its solidified head below it, or names none, is unreadable history-gap", async () => {
    for (const time of [LIVE, LAPSED]) {
      for (const position of ["below", "unnamed"] as const) {
        const { reader, calls } = nodeWith({ time, named: { solid: time, head: time }, position });
        const got = await exactTronMemo.status(AT, reader, Q);
        expect(calls).toContain(`block solid ${AFTER}`);
        expect([time, position, got]).toEqual([time, position, GAP]);
      }
    }
  });

  it("where the presented transaction is found at the solidified level with a failed result, and the search starts there", async () => {
    const found: TronInfo = { blockNumber: AFTER + 1n, result: "REVERT", logs: [] };
    for (const position of ["below", "unnamed"] as const) {
      const { reader, calls } = nodeWith({ time: LAPSED, named: { solid: LAPSED, head: LAPSED }, position, found });
      const got = await exactTronMemo.status(AT, reader, Q);
      expect(calls).toContain(`block solid ${AFTER}`);
      // The failed result consumed the id; a transaction-failed answer needs the search, which the node cannot begin.
      expect([position, got]).toEqual([position, GAP]);
    }
  });
});
