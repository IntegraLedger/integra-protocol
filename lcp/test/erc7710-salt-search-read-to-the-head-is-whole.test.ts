// x402/exact/eip155/erc7710-salt's read: a search of the reference manager's `RedeemedDelegation` logs by root
// delegator, the level holding no single-use value. The read never counted its search whole, so a search read to the
// latest head that found nothing answered `pending`, `search-incomplete`, "not finished", on every call for as long as
// the caller asked. A search read to the latest head is read whole (read-status rules 25 and 26), and the answer is
// what the rules give a read with no single-use value whose listing proves no absence: `pending`, `not-found`, where the
// reader showed its history at the position given (rule 18), from the block after the final head on, so that the next
// call reads on from there; and, where the caller gives no position, `pending`, `absence-unproven`: the read has no
// start for a search to prove absence from, and its listing proves none (rule 18). The ledger is constructed.
import { describe, expect, it } from "vitest";
import type { EvmCursor, EvmReader } from "../src/evm.js";
import { exactErc7710Salt } from "../src/x402.js";
import { atIssue, issuedAt } from "./evm-blocks.js";
import { UNSERVED_EVM } from "./unserved.js";

const NETWORK = "eip155:8453";
const PAYER = "0x1111111111111111111111111111111111111111";
const REF = {
  network: NETWORK,
  payee: "0x2222222222222222222222222222222222222222",
  h: `0x${"ab".repeat(32)}`,
  payer: PAYER,
  asset: "0x3333333333333333333333333333333333333333",
};
const AFTER = 900n;

/** A chain whose finalized head is 1000 and latest 1050, holding every block, with no redemption of the payer's. */
function chainOf(): { reader: EvmReader; ranges: [bigint, bigint][] } {
  const ranges: [bigint, bigint][] = [];
  const heads = { finalized: 1000n, safe: 1020n, latest: 1050n } as const;
  const reader: EvmReader = {
    ...UNSERVED_EVM,
    network: NETWORK,
    receipt: async () => null,
    transaction: async () => null,
    blockNumber: async (tag) => heads[tag],
    call: async () => "0x",
    logs: async (f) => {
      ranges.push([f.fromBlock, f.toBlock]);
      return [];
    },
    block: async (at) => {
      const number = typeof at === "bigint" ? at : heads[at === "latest" ? "latest" : at];
      return { number, timestamp: 1_700_000_000n + number, hash: atIssue(number).hash };
    },
  };
  return { reader, ranges };
}

describe("x402/exact/eip155/erc7710-salt: a search read to the latest head that found nothing", () => {
  it("at a position given whose block the reader holds: not-found, read on from the block after the final head", async () => {
    const { reader, ranges } = chainOf();
    const first = await exactErc7710Salt.status!(issuedAt(REF as never, AFTER), reader, { act: "payment", finality: "finalized" });
    expect(first).toStrictEqual({ state: "pending", reason: "not-found", rangeLeft: false, search: { block: 1001n }, foreign: [] });
    expect(ranges.at(-1)).toStrictEqual([AFTER + 1n, 1050n]);
    const search = (first as { search: EvmCursor }).search;
    const next = await exactErc7710Salt.status!(issuedAt(REF as never, AFTER), reader, { act: "payment", finality: "finalized", search });
    expect(next).toStrictEqual({ state: "pending", reason: "not-found", rangeLeft: false, search: { block: 1001n }, foreign: [] });
    expect(ranges.at(-1)).toStrictEqual([1001n, 1050n]);
  });

  it("with no position given: absence-unproven, never history-gap, its listing read from block 0 to the latest head", async () => {
    const { reader, ranges } = chainOf();
    expect(await exactErc7710Salt.status!(REF as never, reader, { act: "payment", finality: "finalized" })).toStrictEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { block: 1001n },
      foreign: [],
    });
    expect(ranges[0]?.[0]).toBe(0n);
    expect(ranges.at(-1)?.[1]).toBe(1050n);
  });
});
