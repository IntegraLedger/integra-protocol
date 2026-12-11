// The read of x402/exact/stellar/precondition whose option states no position at issue (read-status rule 18): it was
// `unparseable`, with nothing read. The buyer's acts are listed from the oldest ledger the RPC holds; the transaction
// the caller names is looked up by its hash, and the latest ledgers are looked at before a listing too long for one
// `getEvents` call; and no absence is proven, the nonce the listing counts unconsumed among them. On the constructed
// Stellar RPC of stellar-rpc.ts.
import { describe, expect, it } from "vitest";
import { stellarPosition, type StellarReader } from "../src/stellar.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { BASE, LATEST, PAYEE, REF, eventOf, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (reader: StellarReader, search?: unknown, ref: object = {}) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), ...ref } as never,
    reader,
    { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) } as never,
  ) as Promise<Record<string, unknown>>;

/** The buyer's payment under H, which consumed the entry's nonce. */
const ACT: Tx = { name: "act", signer: "buyer", consumed: true, ledger: 110 };
/** A transfer of the buyer's under H to another account, which consumed it: no act, the nonce's consumer. */
const TAKER: Tx = { name: "taker", signer: "buyer", consumed: true, ledger: 110, elsewhere: true };

/** `reader`, the ledger each `events` call without a cursor asks from kept in `asked`. */
function asking(reader: StellarReader, asked: number[]): StellarReader {
  return {
    ...reader,
    events: async (q) => {
      if (q.cursor === undefined) asked.push(q.fromLedger);
      return reader.events(q);
    },
  };
}

describe("x402/exact/stellar/precondition: a read with no position at issue", () => {
  it("lists the buyer's acts from the oldest ledger the RPC holds, and settles on the act it finds", async () => {
    const asked: number[] = [];
    expect(await read(asking(readerOf([ACT]), asked))).toMatchObject({ state: "settled", transaction: hashOf(ACT), presented: "yes" });
    expect(asked).toEqual([1, BASE]);
  });

  it.each([
    ["before the entry's expiration ledger, never instrument-live", LATEST],
    ["past it, never instrument-unused", REF.expiration + 1],
  ])("read through and finding no act, %s: absence-unproven", async (_at, latest) => {
    expect(await read(readerOf([], { latest }))).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { position: lastPositionOf(latest) },
      foreign: [],
    });
  });

  it("another transaction consumed the nonce: absence-unproven, never instrument-consumed", async () => {
    expect(await read(readerOf([TAKER]))).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
  });

  it("the transaction the caller names, which the events index leaves out, is found by its hash, what it moved unread", async () => {
    const r = readerOf([ACT]);
    const unlisted: StellarReader = { ...r, events: async (q) => ({ ...(await r.events(q)), events: [] }) };
    const answer = await read(unlisted, undefined, { transaction: hashOf(ACT) });
    expect(answer).toMatchObject({ state: "settled", transaction: hashOf(ACT), presented: "yes" });
    expect(answer).not.toHaveProperty("moved");
    expect(await read(unlisted)).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("reads on past the ledgers the RPC drops while it lists", async () => {
    // The RPC's oldest ledger moves on between the pages, as a node that keeps a window of ledgers closes each new one.
    const r = readerOf([ACT]);
    const dropping: StellarReader = {
      ...r,
      events: async (q) =>
        q.cursor === undefined
          ? { events: [], oldestLedger: BASE, latestLedger: LATEST, ...(q.fromLedger < BASE ? {} : { cursor: `${(BigInt(105) << 32n).toString().padStart(19, "0")}-0000000000` }) }
          : { events: [eventOf(ACT)], oldestLedger: BASE + 1, latestLedger: LATEST },
    };
    expect(await read(dropping)).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
  });

  it("resumes at the oldest ledger the RPC holds where it has dropped the ledger of the position given", async () => {
    const asked: number[] = [];
    expect(await read(asking(readerOf([ACT]), asked), { position: stellarPosition(BASE - 10, 1) })).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
    expect(asked).toEqual([BASE - 10, BASE]);
  });

  it("a position that is not one is unparseable", async () => {
    expect(await read(readerOf([ACT]), undefined, { position: { number: BASE, hash: "AB".repeat(32) } })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

// A Stellar RPC scans at most 10,000 ledgers in a `getEvents` call, and by default holds seven days of them, 120,960.
describe("x402/exact/stellar/precondition: a read with no position at issue on an RPC that holds seven days of ledgers", () => {
  const latest = 1_000_000;
  const oldest = latest - 120_959;
  /** An RPC holding `txs`, which answers 10,000 ledgers a call with the cursor of the last it scanned, and refuses a start below its oldest. */
  const weekOf = (txs: readonly Tx[]): StellarReader => ({
    ...readerOf(txs, { latest, oldest }),
    events: async (q) => {
      const start = q.cursor === undefined ? q.fromLedger : Number(BigInt(q.cursor.slice(0, 19)) >> 32n) + 1;
      if (start < oldest) return { events: [], oldestLedger: oldest, latestLedger: latest };
      const end = Math.min(q.toLedger, start + 9_999);
      return {
        events: txs.filter((t) => t.ledger >= start && t.ledger <= end).map(eventOf),
        ...(end < q.toLedger ? { cursor: `${((BigInt(end) << 32n) | 0xffffffffn).toString().padStart(19, "0")}-4294967295` } : {}),
        oldestLedger: oldest,
        latestLedger: latest,
      };
    },
  });

  it("finds an act in the latest ledgers in one call", async () => {
    const asked: number[] = [];
    const act = { ...ACT, ledger: latest - 5 };
    expect(await read(asking(weekOf([act]), asked))).toMatchObject({ state: "settled", transaction: hashOf(act), presented: "yes" });
    expect(asked).toEqual([latest - 9_999]);
  });

  it("settles on the payment presented where the latest ledgers hold another act under H", async () => {
    // The buyer's retry under another entry landed in the latest ledgers, and the payment presented days before.
    const presented = { ...ACT, ledger: oldest + 5_000 };
    const retry: Tx = { name: "retry", signer: "buyer", consumed: false, ledger: latest - 5 };
    expect(await read(weekOf([presented, retry]))).toMatchObject({ state: "settled", transaction: hashOf(presented), presented: "yes" });
    expect(await read(weekOf([retry]))).toMatchObject({ state: "settled", transaction: hashOf(retry), presented: "no" });
  });

  it("finds an older act across calls, each reading on from the position the one before answered", async () => {
    const act = { ...ACT, ledger: latest - 12_000 };
    const first = await read(weekOf([act]));
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true });
    expect(await read(weekOf([act]), first["search"])).toMatchObject({ state: "settled", transaction: hashOf(act) });
  });

  it("finds the transaction the caller names by its hash, whatever its ledger, with what it moved", async () => {
    const asked: number[] = [];
    const act = { ...ACT, ledger: latest - 60_000 };
    const answer = await read(asking(weekOf([act]), asked), undefined, { transaction: hashOf(act) });
    expect(answer).toMatchObject({ state: "settled", transaction: hashOf(act), moved: [{ transaction: hashOf(act) }] });
    expect(asked).toEqual([act.ledger]);
  });
});
