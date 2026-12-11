// The walk for a payment whose life no block of the chain shows (the Solana read's walk; read-status rules 13, 23 and
// 25): a message whose blockhash no block has, or a payment presented as a transaction alone, which lands nowhere. The
// read has no value for it, so nothing fixed the search's end, and the walk followed the chain's head for as long as a
// seller read, about 37 GB an hour on mainnet, with a blockhash any payer can make up. It now begins no pass once it has
// read 151 slots past the latest head the search's first call read.
//
// It never answers `failed` for that: the block whose blockhash the message names may be one above the node that
// answered, as a payer's node one slot ahead of the seller's names it; or one not made yet, whose blockhash a payer can
// know, since under Alpenglow the blockhash of a block with no transaction is the SHA-256 of its parent's (agave v4.5.0
// `entry/src/poh.rs`, `tick`; `poh/src/poh_recorder.rs`, `tick_alpenglow`; `ledger/src/blockstore_processor.rs`,
// `InvalidTickHashCount`). Such a message can still land.
//
// The chain is constructed, one block at each slot, the position at issue at 1,000, its head moving 25 slots a call.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { chainOf, issuedAt, slotsFrom } from "./svm-chain.js";
import { F } from "./svm-devnet-replay.js";
import { hPrime, index, landing, refOf } from "./svm-devnet-payment.js";

const query = { act: "payment" as const, finality: "finalized" as const };
const FIRST = 1040n;

/** The read called `times`, through a node whose head, final and confirmed alike, is FIRST at the first call and 25 slots on at each after. */
async function calls(ref: SvmRef, times: number, asked: bigint[], o: { hashes?: ReadonlyMap<bigint, string>; landed?: (call: number) => boolean } = {}): Promise<SvmStatus[]> {
  const at = new Map(o.landed === undefined ? [] : [[1500n, [{ ...landing.transactions[index]!, wire: hPrime, err: { InstructionError: [2, "Custom"] } }]]]);
  const block = chainOf(slotsFrom(1n, 9000n), at, o.hashes);
  const answers: SvmStatus[] = [];
  let search: SvmCursor | undefined;
  for (let i = 1; i <= times; i++) {
    const head = FIRST + 25n * BigInt(i - 1);
    const reader: SvmReader = {
      network: F.network,
      transaction: async () => (o.landed?.(i) ? { ...landing.transactions[index]!, wire: hPrime, err: { InstructionError: [2, "Custom"] }, slot: 1500n } : { notFound: true }),
      signatures: async (_a, p) => (p.before === undefined && o.landed?.(i) ? [{ signature: F.reads[0]!.transaction, slot: 1500n, memo: `[77] lcp:sha256:${ref.h}` }] : []),
      slot: async () => head,
      block: async (s) => {
        asked.push(s);
        return block(s);
      },
      firstAvailableBlock: async () => 0n,
      account: async () => {
        throw new Error("no nonce account in this ledger");
      },
    };
    const a = await svmStatus(ref, reader, search === undefined ? query : { ...query, search });
    answers.push(a);
    if (a.state !== "pending") break;
    search = a.search;
  }
  return answers;
}

describe("a message whose blockhash no block of the chain has", () => {
  it("the walk ends once it has read 151 slots past the first call's head, however long the seller reads: pending, not-found, with no range left, never failed", async () => {
    const asked: bigint[] = [];
    const answers = await calls(await refOf(hPrime, issuedAt(1000n)), 60, asked);
    expect(answers).toHaveLength(60);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "not-found", rangeLeft: false });
    // The blocks to 151 slots past the first call's head, with the rest of the pass that reads past them, and the 150 below
    // the position; and by the last call the head is 1,475 slots on.
    expect(asked.filter((s) => s > FIRST + 2n * 151n)).toEqual([]);
    expect(asked.length).toBeLessThan(500);
  });

  it("a payment presented as a transaction alone that lands nowhere: the same", async () => {
    const { digest: _digest, blockhash: _blockhash, ...rest } = await refOf(hPrime, issuedAt(1000n));
    const asked: bigint[] = [];
    const answers = await calls({ ...rest, transaction: F.reads[1]!.transaction }, 60, asked);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "not-found", rangeLeft: false });
    expect(asked.filter((s) => s > FIRST + 2n * 151n)).toEqual([]);
  });

  it("the blockhash of a block 140 slots above the first call's head, as a payer's node ahead of the seller's names it: the walk meets that block, and reads the message's window from it, never failed before it is closed", async () => {
    const ref = await refOf(hPrime, issuedAt(1000n));
    const of = FIRST + 140n;
    const answers = await calls(ref, 60, [], { hashes: new Map([[of, ref.blockhash!]]) });
    const failed = answers.at(-1) as Extract<SvmStatus, { state: "failed" }>;
    expect(failed).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(failed.through).toBeGreaterThanOrEqual(of + 151n);
  });

  it("the blockhash of a block 400 slots above the first call's head, above where the walk ends: never failed, though the walk has read past that head and the 150 blocks below the position, since the message can still land", async () => {
    const ref = await refOf(hPrime, issuedAt(1000n));
    const answers = await calls(ref, 60, [], { hashes: new Map([[FIRST + 400n, ref.blockhash!]]) });
    expect(answers.every((a) => a.state === "pending")).toBe(true);
    expect(answers.at(-1)).toMatchObject({ reason: "not-found", rangeLeft: false });
  });

  it("the message landed after the walk ended, failed, which the listing finds: the end is fixed then, and the walk reads to it: failed, transaction-failed", async () => {
    const ref = await refOf(hPrime, issuedAt(1000n));
    const answers = await calls(ref, 60, [], { landed: (call) => call >= 25 });
    expect(answers[23]).toMatchObject({ state: "pending", reason: "not-found", rangeLeft: false });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "transaction-failed", position: 1500n });
    expect((answers.at(-1) as { through: bigint }).through).toBeGreaterThanOrEqual(1500n);
  });
});
