// x402/exact/eip155/eip3009: a read of what the search position carries, or of a range the endpoint does not hold,
// that fails on every call is a fault no call passes, answered `unreadable` at the call that begins at it, never
// `pending` while the head advances and the search after the position moves on with it (read-status rule 19).
// Constructed ledger (evm-chain.ts); the logs encoded with viem 2.57.4 over EIP-3009's events as FiatTokenV2_2
// publishes them.
import { encodeAbiParameters, encodeEventTopics, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type EvmCursor, type Hex } from "../src/evm.js";
import { exactEip3009 } from "../src/x402.js";
import { readerOf, wordOf, type Chain, type ChainTx } from "./evm-chain.js";
import { issuedAt } from "./evm-blocks.js";

const ABI = parseAbi([
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;
const PAYEE = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const ELSEWHERE = "0x00000000000000000000000000000000000e15e1" as Hex;
const H = `0x${"ba".repeat(32)}` as Hex;
const T1 = `0x${"11".repeat(32)}` as Hex;
const ref = {
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: PAYER,
  validBefore: "1790000060",
  presented: { token: ASSET, from: PAYER, to: PAYEE, value: "10000", nonce: H },
};

/** The payer's use of H on the asset at `block`, paying `to`: its `AuthorizationUsed` and `Transfer`. */
function use(block: bigint, to: Hex): ChainTx {
  return {
    hash: T1,
    block,
    status: 1,
    from: PAYER,
    to: ASSET,
    logs: [
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: PAYER, nonce: H } }) as Hex[], data: "0x" as Hex },
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [10_000n]) as Hex },
    ],
  };
}
/** A ledger with `txs`, its heads at `final`, `final` + 5 and `final` + 10, H read used on the asset from `usedFrom`. */
function chain(txs: ChainTx[], final: bigint, usedFrom?: bigint): Chain {
  return {
    network: NETWORK,
    heads: { finalized: final, safe: final + 5n, latest: final + 10n },
    time: (b) => 1_700_000_000n + b,
    txs,
    call: async (_to, data, block) => {
      if (data.startsWith("0xe94a0102")) return wordOf(usedFrom !== undefined && block >= usedFrom ? 1n : 0n);
      throw new Error("execution reverted");
    },
  };
}

describe("x402/exact/eip155/eip3009: a fault no call passes", () => {
  it("is unreadable where the read below the position given fails at the below the call began from, though the head moved", async () => {
    // H used on the asset at block 500, below the position given, 900; the endpoint serves no logs below block 751.
    const refused: string[] = [];
    const pruned = (c: Chain) => {
      const r = readerOf(c);
      const logs = r.logs!;
      r.logs = async (f) => {
        if (f.fromBlock >= 751n) return logs(f);
        refused.push(`${f.fromBlock}-${f.toBlock}`);
        throw new ReaderError("history", "logs pruned");
      };
      return r;
    };
    const query = { act: "payment", finality: "finalized" } as const;
    const first = await exactEip3009.status(issuedAt(ref as never, 900n), pruned(chain([use(500n, PAYEE)], 1040n, 500n)), query as never);
    // The read below began at the position given and read nothing there; the position marks it begun, and its range is
    // left for the next call (read-status rule 19).
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 1041n, below: 901n }, foreign: [] });
    const search = (first as { search: EvmCursor }).search;
    // The next call, the head moved on by five blocks: the search after the position reads them, and the read below
    // fails again at block 901.
    const moved = pruned(chain([use(500n, PAYEE)], 1045n, 500n));
    refused.length = 0;
    expect(await exactEip3009.status(issuedAt(ref as never, 900n), moved, { ...query, search } as never)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(moved.asked).toContain("logs * 1041-1055");
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every((r) => r.endsWith("-900"))).toBe(true);
  });

  it("is unreadable where the read of the transaction the position carries fails, though the head moved", async () => {
    // H used on the asset at block 1010 paying another account; the first call meets it and carries it.
    const query = { act: "payment", finality: "finalized" } as const;
    const first = await exactEip3009.status(issuedAt(ref as never, 900n), readerOf(chain([use(1010n, ELSEWHERE)], 1040n, 1010n)), query as never);
    expect(first).toMatchObject({ state: "pending", search: { block: 1041n, found: T1 } });
    const search = (first as { search: EvmCursor }).search;
    // The next call, the head moved on: the endpoint fails every read of the carried transaction's receipt.
    const moved = readerOf(chain([use(1010n, ELSEWHERE)], 1045n, 1010n));
    const receipt = moved.receipt;
    let asked = 0;
    moved.receipt = async (tx) => {
      if (tx.toLowerCase() === T1) {
        asked++;
        throw new ReaderError("transport", "rate limited");
      }
      return receipt(tx);
    };
    expect(await exactEip3009.status(issuedAt(ref as never, 900n), moved, { ...query, search } as never)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(asked).toBe(1);
  });

  it("is pending search-incomplete, with range left, where the endpoint's final head is below the position given, and searches nothing", async () => {
    // A node behind the position the caller gives: its final head, 1040, and its latest, 1050, below block 1100. The range
    // is one the reader has not reached, not history it lacks (read-status rules 4, 18 and 19): no search is made from
    // it, and the answer waits for the reader's final head to reach it.
    const reader = readerOf(chain([], 1040n));
    const a = await exactEip3009.status(issuedAt(ref as never, 1100n), reader, { act: "payment", finality: "finalized" } as never);
    expect(reader.asked).toContain("block latest");
    expect(reader.asked.filter((x) => x.startsWith("logs "))).toEqual([]);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
  });
});
