// The search reads each block by its height, its raw extrinsics and then the record of each item it needs (the
// profile's rule 8), and compares the record's hash with the item's. A record of another item was read as one the
// search must read again: it held the search at that item with no reason and the search read on, so that where the
// block was the one the call began from, every call answered `pending`, `search-incomplete`, at the same position, for
// as long as the endpoint answered so. At or below the finalized height the block is one GRANDPA never gives up, so a
// record of another item there is no reorganisation that a later call reads past: the endpoint does not hold the
// record of the item it listed, as a member of a pool that has not yet finalized that height answers from another
// fork's block there. read-status rule 19: an answer that shows the endpoint does not hold what the
// read asked, here a call that classifies an item the search met, ends the search, `history-gap`; where that is at the
// position the call began from, the answer is `unreadable` by it, unless what was read decides, and a fault no call
// can pass is answered so at the call that begins at it, never `pending` for ever.
//
// The ledger is constructed (test/polkadot-ledger.ts). The payer's presented extrinsic, at nonce 5, paying the payee
// and carrying the remark, landed as item 0 of block 100 and consumed the nonce. The endpoint lists that item in block
// 100's raw extrinsics, and answers its record with another item's hash. The chain's validation of the presented
// extrinsic answers invalid, its nonce being consumed.
import { describe, expect, it } from "vitest";
import { extrinsicHash, polkadotStatus, type PolkadotQuery, type PolkadotReader } from "../src/polkadot.js";
import { call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
/** The item whose hash the endpoint's record of block 100's item 0 carries: another extrinsic of the payer's. */
const ANOTHER = signed(PAYER, NONCE + 1, call.remark());
const CONSUMED = { finalized: BigInt(NONCE) + 1n, head: BigInt(NONCE) + 1n };

/** The ledger at a finalized height and a head, block 100 holding the presented extrinsic, landed. */
const ledger = (finalized: bigint, head: bigint): Ledger => ({
  blocks: new Map([[100n, [{ raw: PRESENTED, events: [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()] }]]]),
  finalized,
  head,
  nonce: CONSUMED,
});

/** The ledger's reader, whose record of block 100's item 0 is of another item: its hash is `ANOTHER`'s. */
function endpoint(l: Ledger, asked: Asked): PolkadotReader {
  const r = readerOf(l, asked);
  return {
    ...r,
    extrinsic: async (b, index) => {
      const x = await r.extrinsic(b, index);
      return x !== null && x.at.height === 100n && index === 0 ? { ...x, hash: extrinsicHash(ANOTHER) } : x;
    },
  };
}

describe("a record of another item than the block lists, at or below the finalized height", () => {
  it("ends the search there, history-gap: unreadable at every call that begins at it, as the head moves on", async () => {
    const ref = refOf(PRESENTED);
    let query: PolkadotQuery = { act: "payment", finality: "finalized", after: 97n };
    const answers: unknown[] = [];
    const asked: Asked[] = [];
    for (const l of [ledger(105n, 108n), ledger(110n, 112n), ledger(115n, 118n)]) {
      const log: Asked = [];
      const a = await polkadotStatus(ref, endpoint(l, log), query);
      answers.push(plain(a));
      asked.push(log);
      // The caller keeps the position it holds where an answer gives none.
      if (a.state === "pending" && a.search !== undefined) query = { ...query, search: a.search };
    }
    const gap = { state: "unreadable", reason: "history-gap", foreign: [] };
    expect(answers).toEqual([
      // The first call began at block 98 and read 98 and 99 before the record of block 100's item 0 ended it there: it
      // moved the search on, and gives the position of that read, from which the next call makes it again.
      { state: "pending", reason: "search-incomplete", rangeLeft: true, search: { next: "100" }, foreign: [] },
      // Every later call begins at block 100, at or below the finalized height, and the read that ends it is the
      // first of the search: nothing read decides, so the answer is unreadable by that read's reason.
      gap,
      gap,
    ]);
    // The exercise: every call read block 100's raw extrinsics and asked for the record of its item 0.
    for (const log of asked) expect(log).toEqual(expect.arrayContaining(["raw 100", "extrinsic 100 0"]));
  });
});
