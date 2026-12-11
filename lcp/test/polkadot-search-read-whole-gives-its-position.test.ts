// A Polkadot search read to the head proves no absence, so a payment that never landed is read again and again, and
// read-status rule 19 has each answer give the position the search reached, from which the next call reads on. Read
// whole, it gave one only where it kept the head the chain's validation proved: with none, as for an extrinsic the
// chain no longer answers valid, the next call searched again from the position at issue, for ever, at a cost that grew
// with the sale's age, and `rangeLeft` went from true to false and back. Every such answer now gives the block after the
// finalized height, the first block that can still change.
//
// The ledger is constructed (test/polkadot-ledger.ts): the position at issue block 10, the account nonce past the signed
// one, no block holding an item, and the chain's validation of the presented extrinsic not valid.
import { describe, expect, it } from "vitest";
import { polkadotStatus, POLKADOT_BOUNDS, type PolkadotQuery } from "../src/polkadot.js";
import { call, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const at = (finalized: bigint, head: bigint): Ledger => ({
  blocks: new Map(),
  finalized,
  head,
  nonce: { finalized: BigInt(NONCE) + 1n, head: BigInt(NONCE) + 1n },
});

describe("a Polkadot search across calls, each given the position the last answered", () => {
  it("reads each finalized block once, whatever the calls: read whole, it gives the block after the finalized height", async () => {
    expect(POLKADOT_BOUNDS.searchBlocks).toBe(64);
    const ref = refOf(PRESENTED, 10n);
    // Three calls to the head, two there, and two once the chain has moved on.
    const ledgers = [at(200n, 202n), at(200n, 202n), at(200n, 202n), at(200n, 202n), at(200n, 202n), at(206n, 208n), at(206n, 208n)];
    let query: PolkadotQuery = { act: "payment", finality: "finalized" };
    const answers: unknown[] = [];
    const read: string[] = [];
    for (const l of ledgers) {
      const asked: Asked = [];
      const a = await polkadotStatus(ref, readerOf(l, asked), query);
      const raws = asked.flatMap((x) => (x.startsWith("raw ") ? [Number(x.slice(4))] : []));
      read.push(`${raws[0]} to ${raws.at(-1)}`);
      answers.push(plain(a));
      query = { act: "payment", finality: "finalized", ...(a.state === "pending" && a.search !== undefined ? { search: a.search } : {}) };
    }
    const held = (next: string, rangeLeft: boolean) => ({ state: "pending", reason: "search-incomplete", search: { next }, rangeLeft, foreign: [] });
    expect(answers).toEqual([held("75", true), held("139", true), held("201", false), held("201", false), held("201", false), held("207", false), held("207", false)]);
    // Each call reads on from the position; read whole, it reads again only the blocks above the finalized height.
    expect(read).toEqual(["11 to 74", "75 to 138", "139 to 202", "201 to 202", "201 to 202", "201 to 208", "207 to 208"]);
  });
});
