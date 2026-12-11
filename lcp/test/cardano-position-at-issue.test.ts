// The Cardano read and its position at issue (the profile x402-exact-cardano, rules 14 and 19; read-status rules 4, 18
// and 19). The read held the position to the indexer's tip, not to the final head, the tip less the security parameter;
// and a search that stopped above the final mark never read again the blocks it had passed there, which the ledger can
// still change, so a payment a rollback put in one of them was not found at any later call.
//
// The ledger is test/cardano-world.ts's, as test/cardano.test.ts builds it: the tip at height 1100, a security parameter
// of 10, so that the final head is 1090, and the payer's body past its TTL. Each reading runs through the address method
// and the Masumi lock, the two pairings' reads.
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/core.js";
import { exactCardano, exactCardanoLock, type CardanoReader, type CardanoRef } from "../src/cardano.js";
import { ReaderError } from "../src/evm.js";
import { CRED, REF_INPUT, addressOf, bech, inputN, masumiDatum, readerOf, refFor, txOf, type World } from "./cardano-world.js";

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
/** The reference of the presented body, its option stating a block at `number`, whose hash no read holds to the ledger. */
const HASH = "010a72de1932eadc6019318de078277ebb9f0ffd681d5dd8900dd636116b462b";
const refAt = (method: Method, number = 1000n): CardanoRef => ({ ...refFor(bodyOf(method).id, H, method, TTL), position: { number, hash: HASH } });
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
const read = async (ref: CardanoRef, reader: CardanoReader, search?: object) =>
  plain(await (ref.method === "default" ? exactCardano : exactCardanoLock).status(ref, reader, { act: "payment", finality: 10n, ...(search === undefined ? {} : { search }) } as never));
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

describe.each(METHODS)("a Cardano search stopped above the final mark, on the method %s", (method) => {
  /** Another transaction of the payer's, carrying another H, and the payer's retry. */
  const other = txOf({ inputs: [inputN(7)], outputs: [{ to: "payee", coin: 2000000n }], h: `0x${"cd".repeat(32)}` as AtrHash, ttl: TTL });
  const retry = bodyOf(method, inputN(8));
  const listed = (b: { id: `0x${string}` }, blockHeight: bigint) => ({ txId: b.id, blockHeight });
  const unspent = (tip: bigint) => ({ address: bech(addressOf("payer")), slot: tip * 20n });
  /** The ledger at `tip`, after a rollback put the retry in block 1092. */
  const rolled = (tip: bigint) =>
    readerOf(world({ tip, through: tip, output: unspent(tip), txs: new Map([[retry.id, held(retry.bytes, 1092n)], [other.id, held(other.bytes, 1096n)]]), listed: [listed(retry, 1092n), listed(other, 1096n)] }));

  it("reads again, once it reaches the tip, the blocks it had passed above it: a payment a rollback put in one settles", async () => {
    // The tip at 1100: the read of a transaction in block 1095, above the final head, 1090, fails.
    const before = readerOf(world({ txs: new Map([[other.id, held(other.bytes, 1095n)]]), listed: [listed(other, 1095n)] }));
    const failing: CardanoReader = {
      ...before,
      transaction: async (id, cbor) => {
        if (id === other.id) throw new ReaderError("transport", "rate limited");
        return before.transaction(id, cbor);
      },
    };
    const first = await read(refAt(method), failing);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", search: { from: "1095", again: "1091" }, rangeLeft: true, foreign: [] });
    // The next call reads on to the tip, and goes back to the first block it had read above the final mark.
    const second = await read(refAt(method), rolled(1103n), { from: 1095n, again: 1091n });
    expect(second).toMatchObject({ state: "pending", reason: "absence-unproven", search: { from: "1091" } });
    expect(await read(refAt(method), rolled(1130n), { from: 1091n })).toMatchObject({ state: "settled", transaction: retry.id, presented: "no" });
  });

  it("carries the block to read again through every call that does not reach the tip", async () => {
    const crowd = Array.from({ length: 1001 }, (_, n) => txOf({ inputs: [inputN(100 + n)], outputs: [{ to: "payee", coin: 2000000n }], h: `0x${"cd".repeat(32)}` as AtrHash, ttl: TTL }));
    const w = world({ tip: 1130n, through: 1130n, output: unspent(1130n), txs: new Map(crowd.map((t) => [t.id, held(t.bytes, 1097n)])), listed: crowd.map((t) => listed(t, 1097n)) });
    // The bound stops the call at block 1097, now at or below the final head, 1120: what it passed below is read as final,
    // and the blocks an earlier call read above its own final mark are still to read again.
    expect(await read(refAt(method), readerOf(w), { from: 1095n, again: 1091n })).toMatchObject({ search: { from: "1097", skip: 1000, again: "1091" }, rangeLeft: true });
  });

  it("a search position whose block to read again is past the one it reads first is unparseable, nothing read", async () => {
    expect(await read(refAt(method), readerOf(world()), { from: 1095n, again: 1096n })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});
