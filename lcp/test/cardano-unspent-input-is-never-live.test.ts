// x402-exact-cardano.md, rules 17 and 20, and read-status rules 22 and 25: the indexer reads the reference's input as
// unspent where it holds no transaction that spent it, so an indexer that left the spending transaction out answers
// the input unspent as well. The input is counted unconsumed only from the indexer and the search over its credential
// listing, which prove no absence. Before its TTL the read answered such an input `pending`, `instrument-live`: a
// payment that landed and is final read as one that can still land.
//
// The ledger is test/cardano-world.ts's, as test/cardano.test.ts builds it: the presented body spends the reference's
// input and pays the payee, landed at height 1050 with the tip at 1100 and a security parameter of 10, so final; its
// TTL, slot 24,000, is past the tip's slot, 22,000. An indexer that left it out answers the input unspent at its tip,
// the lookup of the body's id not found, and a listing of the payer's credential without it. Each case asserts its
// answer and that the read asked for the credential's listing.
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/core.js";
import { exactCardano } from "../src/cardano.js";
import { REF_INPUT, addressOf, bech, readerOf, refFor, txOf, type World } from "./cardano-world.js";

const H = `0x${"ab".repeat(32)}` as AtrHash;
const TTL = 1200n * 20n;
const P = txOf({ inputs: [REF_INPUT], outputs: [{ to: "payee", coin: 2000000n }, { to: "payer", coin: 5n }], h: H, ttl: TTL });
const QUERY = { act: "payment" as const, finality: 10n };
/** The position at issue the option states, as issued, which the reference carries: height 1000 and its block's hash. */
const AT = { number: 1000n, hash: "010a72de1932eadc6019318de078277ebb9f0ffd681d5dd8900dd636116b462b" };
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

/** The ledger at tip 1100, the input read unspent at the tip; the body landed at 1050 where `holds` is set. */
const world = (holds: boolean): World => ({
  k: 10n,
  tip: 1100n,
  held: 900n,
  genesis: true,
  txs: holds ? new Map([[P.id, { bytes: P.bytes, height: 1050n, valid: true, holders: ["payer"] }]]) : new Map(),
  output: { address: bech(addressOf("payer")), slot: 1100n * 20n },
  listed: holds ? [{ txId: P.id, blockHeight: 1050n }] : [],
  through: 1100n,
});

describe("a Cardano payment whose input the indexer reads unspent before the TTL", () => {
  it("the indexer holds the body that spent it: the read finds it and settles", async () => {
    const reader = readerOf(world(true));
    const a = plain(await exactCardano.status({ ...refFor(P.id, H, "default", TTL), position: AT }, reader, QUERY as never));
    expect(a).toMatchObject({ state: "settled", transaction: P.id, presented: "yes" });
  });

  it("the indexer left the body out, its listing too: absence-unproven at the first block above the final mark, never instrument-live", async () => {
    const reader = readerOf(world(false));
    const a = plain(await exactCardano.status({ ...refFor(P.id, H, "default", TTL), position: AT }, reader, QUERY as never));
    expect(a.reason).not.toBe("instrument-live");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { from: "1091" }, rangeLeft: false, foreign: [] });
    // The read read the input and asked for the payer's credential's listing, which left the body out.
    expect(reader.calls).toContain("output");
    expect(reader.calls).toContain("credentialTransactions");
  });
});
