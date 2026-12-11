// The position at issue of a Cardano read, held to the ledger by the hash of the block at its height (the profile
// x402-exact-cardano, rules 14 and 19; read-status rules 4, 16, 18 and 19). The read took any block the indexer served
// at that height as the history the act would be in, whatever its hash, so a position of another chain proved it; it
// held the position to the indexer's tip, not to the final head, the tip less the security parameter; and it read that
// block before the lookups by id, so that an indexer that does not hold it hid the act a lookup would have found.
//
// The ledger is test/cardano-world.ts's, as test/cardano.test.ts builds it: the tip at height 1100, a security parameter
// of 10, so that the final head is 1090, and the payer's body past its TTL. Each reading runs through the address method
// and the Masumi lock, the two pairings' reads.
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/core.js";
import { exactCardano, exactCardanoLock, type CardanoReader, type CardanoRef } from "../src/cardano.js";
import { ReaderError } from "../src/evm.js";
import { CRED, REF_INPUT, addressOf, bech, blockHashAt, inputN, masumiDatum, readerOf, refFor, txOf, type World } from "./cardano-world.js";

const H = `0x${"ab".repeat(32)}` as AtrHash;
const TTL = 1090n * 20n;
const METHODS = ["default", "masumi"] as const;
type Method = (typeof METHODS)[number];
/** The body the payer signed for a method, paying the payee, or on the lock depositing for it; from `input`. */
const bodyOf = (method: Method, input = REF_INPUT) =>
  txOf({ inputs: [input], outputs: [method === "masumi" ? { to: "escrow", coin: 2000000n, datum: masumiDatum(CRED.payee) } : { to: "payee", coin: 2000000n }], h: H, ttl: TTL });
const held = (bytes: Uint8Array, height: bigint) => ({ bytes, height, valid: true, holders: ["payer" as const] });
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
/** The ledger holding the presented body, or another of the payer's, at 1050, the presented one found by its id and the other by the search. */
const landed = (method: Method, input = REF_INPUT): World => {
  const b = bodyOf(method, input);
  return world({
    txs: new Map([[b.id, held(b.bytes, 1050n)]]),
    ...(input === REF_INPUT ? { output: { address: bech(addressOf("payer")), spentBy: b.id } } : { listed: [{ txId: b.id, blockHeight: 1050n }] }),
  });
};
/** The reference of the presented body, its option stating block 1000 by its hash, by that hash with its last digit changed, or another height. */
const refAt = (method: Method, number = 1000n, hash = blockHashAt(number)): CardanoRef => ({ ...refFor(bodyOf(method).id, H, method, TTL), position: { number, hash } });
const OTHER = `${blockHashAt(1000n).slice(0, -1)}9`;
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
const read = async (ref: CardanoRef, reader: CardanoReader, search?: object) =>
  plain(await (ref.method === "default" ? exactCardano : exactCardanoLock).status(ref, reader, { act: "payment", finality: 10n, ...(search === undefined ? {} : { search }) } as never));
const unreadable = (reason: string) => ({ state: "unreadable", reason, foreign: [] });
/** The reader whose lookup of a transaction fails. */
const lookupFails = (w: World): CardanoReader => ({
  ...readerOf(w),
  transaction: async () => {
    throw new ReaderError("transport", "rate limited");
  },
});

describe.each(METHODS)("a Cardano position at issue the indexer's ledger holds under another hash, on the method %s", (method) => {
  it("with no act found, is position-mismatch at every call, one resumed from a search position and one whose lookup fails among them", async () => {
    expect(await read(refAt(method), readerOf(world()))).toEqual({ state: "pending", reason: "absence-unproven", search: { from: "1091" }, rangeLeft: false, foreign: [] });
    expect(await read(refAt(method, 1000n, OTHER), readerOf(world()))).toEqual(unreadable("position-mismatch"));
    expect(await read(refAt(method, 1000n, OTHER), readerOf(world()), { from: 1091n })).toEqual(unreadable("position-mismatch"));
    expect(await read(refAt(method, 1000n, OTHER), lookupFails(world()))).toEqual(unreadable("position-mismatch"));
    expect(await read(refAt(method), lookupFails(world()))).toEqual(unreadable("transport"));
  });

  it("with the act found by its id or by the search, which are made all the same, is settled", async () => {
    for (const [input, presented] of [[REF_INPUT, "yes"], [inputN(1), "no"]] as const) {
      expect(await read(refAt(method, 1000n, OTHER), readerOf(landed(method, input)))).toMatchObject({ state: "settled", transaction: bodyOf(method, input).id, presented });
    }
  });
});

describe.each(METHODS)("a Cardano position at issue above the final head, at or below the tip, on the method %s", (method) => {
  it("is a range the indexer has not reached: no search, the search position given given back, an act a lookup finds standing", async () => {
    const pending = { state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] };
    expect(await read(refAt(method, 1091n), readerOf(world()))).toEqual(pending);
    expect(await read(refAt(method, 1091n), readerOf(world()), { from: 1080n, skip: 2 })).toEqual({ ...pending, search: { from: "1080", skip: 2 } });
    expect(await read(refAt(method, 1091n), readerOf(landed(method)))).toMatchObject({ state: "settled", presented: "yes" });
    // At the final head, the position is final, and the search is made from it.
    expect(await read(refAt(method, 1090n), readerOf(world()))).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });
});

describe.each(METHODS)("a Cardano position at issue at which the indexer holds no block, on the method %s", (method) => {
  it("is history-gap, the act a lookup by its id finds deciding first", async () => {
    expect(await read(refAt(method), readerOf(world({ held: 1001n })))).toEqual(unreadable("history-gap"));
    expect(await read(refAt(method), readerOf({ ...landed(method), held: 1001n }))).toMatchObject({ state: "settled", presented: "yes" });
  });
});
