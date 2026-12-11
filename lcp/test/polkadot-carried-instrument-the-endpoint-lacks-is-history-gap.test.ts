// The search position carries `instrument`, the timepoint of the signer's extrinsic at the signed nonce, which the
// search found in a finalized block, and the next call reads it again (the profile's rule 8). A read of it that the
// endpoint answered it does not hold, its block pruned or its record absent, was taken as "not located": the item was
// carried again and the search ran on with the head, so that every call answered `pending`, `search-incomplete`, and a
// fault no call can pass never surfaced; and where the timepoint a settler named was that same extrinsic, the read of
// the hint passed it over and the position dropped it, never to read it again. read-status rule 19: a read of a
// carried item that fails, where the position given holds it, ends the search at the position the call began from,
// however far the search moved on elsewhere, and the answer is `unreadable` by that read's reason, here `history-gap`,
// unless what was read decides it. The position the caller holds still names the item, and an endpoint that holds its
// block reads it again.
//
// The ledger is constructed (test/polkadot-ledger.ts). The payer's presented extrinsic, at nonce 5, never landed; the
// payer's other extrinsic at nonce 5, a transfer to another account holding no remark, landed in block 100 and
// consumed the nonce. The chain's validation of the presented extrinsic answered valid at 98, so every pending answer
// keeps a position.
import { describe, expect, it } from "vitest";
import { polkadotStatus, type PolkadotLanded, type PolkadotQuery } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const OTHER = new Uint8Array(32).fill(0x66);
const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const CONSUMER = signed(PAYER, NONCE, call.transferKeepAlive(OTHER, 1));
const T = `${blockHash(100n)}-0`;
const CONSUMED = { finalized: BigInt(NONCE) + 1n, head: BigInt(NONCE) + 1n };
const GAP = { state: "unreadable", reason: "history-gap", foreign: [] };

/** The ledger at a finalized height and a head, block 100 holding the consumer, as the endpoint serves it. */
function ledger(finalized: bigint, head: bigint, endpoint: { pruned?: true; noRecord?: true } = {}): Ledger {
  return {
    blocks: new Map([[100n, [{ raw: CONSUMER, events: [ev.transferred(PAYER, OTHER, 1), ev.success()], ...(endpoint.noRecord ? { noRecord: true } : {}) }]]]),
    finalized,
    head,
    nonce: CONSUMED,
    valid: 98n,
    ...(endpoint.pruned ? { missing: [100n] } : {}),
  };
}

/**
 * The first call, from block 99, the position at issue each reference states: the search finds the consumer at block
 * 100 and reads to the head.
 */
async function first(ref: PolkadotLanded): Promise<PolkadotQuery> {
  const asked: Asked = [];
  const a = await polkadotStatus(ref, readerOf(ledger(100n, 102n), asked), { act: "payment", finality: "finalized" });
  expect(asked).toContain("extrinsic 100 0");
  // The consumer carries no H: instrument-consumed, which the search, proving no absence, answers absence-unproven.
  expect(plain(a)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { next: "101", instrument: T, validated: "98" }, foreign: [] });
  if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
  return { act: "payment", finality: "finalized", search: a.search };
}

describe("the instrument's extrinsic a search position carries, which the endpoint answers it does not hold", () => {
  it("its block pruned, while the head moves on: unreadable, history-gap, at every call, the position kept, until an endpoint holds it", async () => {
    const ref = refOf(PRESENTED, 99n);
    let query = await first(ref);
    const answers: unknown[] = [];
    const asked: Asked[] = [];
    for (const l of [ledger(105n, 108n, { pruned: true }), ledger(110n, 112n, { pruned: true }), ledger(115n, 118n)]) {
      const log: Asked = [];
      const a = await polkadotStatus(ref, readerOf(l, log), query);
      answers.push(plain(a));
      asked.push(log);
      // The caller keeps the position it holds where an answer gives none.
      if (a.state === "pending" && a.search !== undefined) query = { ...query, search: a.search };
    }
    expect(answers).toEqual([
      GAP,
      GAP,
      // An endpoint that holds block 100 reads the consumer again, and the search reads on to the head.
      { state: "pending", reason: "absence-unproven", rangeLeft: false, search: { next: "116", instrument: T, validated: "98" }, foreign: [] },
    ]);
    // The exercise: each call read the carried extrinsic's block, and the hash that holds the position at issue to the
    // chain; where the endpoint did not hold the block, the search was not made, and nothing the call read needed the
    // reference held to the presented extrinsic, so no runtime was read.
    expect(asked[0]).toEqual(["raw 100", "hash 99"]);
    expect(asked[1]).toEqual(["raw 100", "hash 99"]);
    expect(asked[2]).toEqual(expect.arrayContaining(["raw 100", "extrinsic 100 0", "hash 101", "raw 101", "hash 115", "raw 115"]));
  });

  it("its block held and its record answered absent: unreadable, history-gap", async () => {
    const ref = refOf(PRESENTED, 99n);
    const query = await first(ref);
    const asked: Asked = [];
    const a = await polkadotStatus(ref, readerOf(ledger(105n, 108n, { noRecord: true }), asked), query);
    // The carried extrinsic is the signer's own: its block's runtime and metadata are read to decode it, then its
    // record; and the hash that holds the position at issue to the chain.
    expect(asked).toEqual(["raw 100", "runtime 100", "metadata 100", "extrinsic 100 0", "hash 99"]);
    expect(plain(a)).toEqual(GAP);
  });

  it("the timepoint a settler named being that same extrinsic, its block pruned: unreadable, history-gap, never passed over as a hint", async () => {
    const ref: PolkadotLanded = { ...refOf(PRESENTED, 99n), transaction: T };
    const query = await first(ref);
    const asked: Asked = [];
    const a = await polkadotStatus(ref, readerOf(ledger(105n, 108n, { pruned: true }), asked), query);
    expect(asked).toEqual(["raw 100", "hash 99"]);
    expect(plain(a)).toEqual(GAP);
  });
});
