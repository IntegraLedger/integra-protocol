// A Tron search range that starts below the lowest block the node holds (the profile x402-exact-tron-lcp-trc20-memo,
// rule 8, The search for H; read-status rule 19). java-tron's getblockbylimitnext answers the first endNum - startNum
// blocks its block store holds whose key is at or above startNum's, a key being the block's number, eight bytes
// big-endian, then its hash (java-tron at 4e8389f1: GetBlockByLimitNextServlet.java:45-46, Wallet.java:1848-1855,
// BlockStore.java:41-44, Chainbase.java:172-205, LevelDbDataSourceImpl.java:345-363, Sha256Hash.java:252-258). A lite
// full node holds the genesis block and only its latest blocks (DbLite.java:47, :460-485), so for a start below them the
// answer begins at the lowest block it holds, above the one asked, and is never empty. The read took that block as the
// one asked, and ended the search unparseable, an answer out of form; the node does not hold the blocks asked, and the
// read ends the search history-gap.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTronMemo, type TronBlock, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const SOLID = 86542795n;
const HEAD = 86542797n;
/** The lowest block above the genesis block the pruned node holds. */
const LOWEST = 86542780n;
// Past the presented transaction's lapse: the time is no part of what this test shows.
const NOW = 1790300730000n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const ZERO = `0x${"00".repeat(32)}` as const;

/**
 * A pruned node, as java-tron answers on a lite full node: it holds block 0 and the blocks from `LOWEST` to its head at
 * each level; `getblockbylimitnext` gives the first `end - start` blocks it holds at or above `start`, and
 * `getblockbynum` `{}` for a block it does not hold. The payment presented is found at the solidified level, where
 * `reverted` gives its block, with a failed result; elsewhere neither lookup finds it. Records each range asked.
 */
function pruned(reverted?: bigint): { reader: TronReader; asked: string[] } {
  const top = { solid: SOLID, head: HEAD };
  const block = (n: bigint): TronBlock => ({ blockId: n === 0n ? ZERO : blockId(n), number: n, parentHash: n === 0n ? ZERO : n === 1n ? ZERO : blockId(n - 1n), transactions: [] });
  const holds = (n: bigint, level: TronLevel): boolean => n === 0n || (n >= LOWEST && n <= top[level]);
  const asked: string[] = [];
  const reader: TronReader = {
    network: REF.network,
    info: async (txid, level) =>
      txid === REF.txid && reverted !== undefined && level === "solid"
        ? { blockNumber: reverted, result: "REVERT", logs: [] }
        : { notFound: true, timestamp: NOW },
    transaction: async () => null,
    now: async (level) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
    blocks: async (start, end, level) => {
      asked.push(`${level} ${start}`);
      const out: TronBlock[] = [];
      for (let n = start; n <= top[level] && out.length < Number(end - start); n = n < LOWEST ? LOWEST : n + 1n) {
        if (holds(n, level)) out.push(block(n));
      }
      return { head: top[level], blocks: out };
    },
    block: async (n, level) => ({ block: holds(n, level) ? block(n) : null }),
  };
  return { reader, asked };
}

const HISTORY_GAP = { state: "unreadable", reason: "history-gap", foreign: [] };

describe("a Tron range that starts below the lowest block a pruned node holds", () => {
  it("from the genesis block, the position at issue: history-gap at the call that begins there", async () => {
    const { reader, asked } = pruned();
    const genesis: TronRef = { ...REF, position: { number: 0n, hash: ZERO.slice(2) } };
    const got = await exactTronMemo.status(genesis, reader, { act: "payment", finality: "solidified" });
    // The exercise: the range was asked from block 1, and the node answered from its lowest block.
    expect(asked[0]).toBe("solid 1");
    expect(got).toEqual(HISTORY_GAP);
  });

  it("from a search position below it, beside a payment presented that reverted: history-gap at the call that begins there", async () => {
    const { reader, asked } = pruned(SOLID);
    const at = LOWEST - 10n;
    // The position at issue the genesis block, which the node holds: the read holds it to the chain at this call too.
    const issued: TronRef = { ...REF, position: { number: 0n, hash: ZERO.slice(2) } };
    const got = await exactTronMemo.status(issued, reader, {
      act: "payment",
      finality: "solidified",
      search: { number: at, blockId: blockId(at) },
    });
    expect(asked[0]).toBe(`solid ${at + 1n}`);
    expect(got).toEqual(HISTORY_GAP);
  });
});
