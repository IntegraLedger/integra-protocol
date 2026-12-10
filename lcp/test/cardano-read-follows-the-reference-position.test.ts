// read-status rule 4: the position a read starts from is the position at issue the option states, which `reference`
// takes from the seller's own option into the reference, and nothing a caller of `status` writes. The read of
// `x402/exact/cardano` took its start from the query's `after`, so a caller could start the read above the act, or give
// a reference that states none a history it never stated.
//
// The ledger is test/cardano-world.ts's, as test/cardano.test.ts builds it: the tip at height 1100, a security parameter
// of 10, the payer's body absent, its TTL passed, and its input unspent. Each case gives the query an `after` at run
// time and the reference another position, or none: the read follows the reference.
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/core.js";
import { exactCardano, type CardanoRef } from "../src/cardano.js";
import { REF_INPUT, addressOf, bech, readerOf, refFor, txOf, type World } from "./cardano-world.js";

const H = `0x${"ab".repeat(32)}` as AtrHash;
const TTL = 1090n * 20n;
const P = txOf({ inputs: [REF_INPUT], outputs: [{ to: "payee", coin: 2000000n }], h: H, ttl: TTL });
/** A block's hash in Cardano's spelling: 64 hex digits in lower case. Nothing reads it yet. */
const HASH = "010a72de1932eadc6019318de078277ebb9f0ffd681d5dd8900dd636116b462b";
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

const world = (over: Partial<World> = {}): World => ({
  k: 10n,
  tip: 1100n,
  held: 900n,
  genesis: true,
  txs: new Map(),
  output: { address: bech(addressOf("payer")), slot: 1100n * 20n },
  listed: [],
  through: 1100n,
  ...over,
});
const at = (number: bigint): CardanoRef => ({ ...refFor(P.id, H, "default", TTL), position: { number, hash: HASH } });
const read = async (w: World, ref: CardanoRef, after: bigint) =>
  plain(await exactCardano.status(ref, readerOf(w), { act: "payment", finality: 10n, after } as never));

describe("the Cardano read starts from the reference's position, never from the query's after", () => {
  it("a reference at 1000 and a query after 1200, above the tip: the read searches from 1001 to the tip", async () => {
    expect(await read(world(), at(1000n), 1200n)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      search: { from: "1091" },
      rangeLeft: false,
      foreign: [],
    });
  });

  it("a reference at 1200, above the tip, and a query after 1000: the range is one the indexer has not reached", async () => {
    expect(await read(world(), at(1200n), 1000n)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
  });

  it("a reference that states none and a query after 1000, which the indexer does not hold: the read has no position and reads no history", async () => {
    const reader = readerOf(world({ held: 1001n }));
    const heights: bigint[] = [];
    const slotAt = reader.slotAt.bind(reader);
    reader.slotAt = async (height) => (heights.push(height), slotAt(height));
    const a = plain(await exactCardano.status(refFor(P.id, H, "default", TTL), reader, { act: "payment", finality: 10n, after: 1000n } as never));
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { from: "1091" }, rangeLeft: false, foreign: [] });
    // The block read below the tip is the final mark's alone, for the TTL: none at the query's 1000.
    expect(heights).toEqual([1090n]);
  });
});
