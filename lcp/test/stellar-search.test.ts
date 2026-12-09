// The search of x402/exact/stellar/precondition across pages and calls, on the constructed Stellar RPC of
// stellar-rpc.ts: what a failure after the search has read a page keeps (read-status.md rule 19), and the position a
// search read through answers, from which the next call resumes near the head (the profile
// x402-exact-stellar-precondition.md, rule 15).
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stellarPosition, type StellarReader } from "../src/stellar.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { BASE, LATEST, PAYEE, REF, eventOf, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (reader: StellarReader, search?: unknown) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), fromLedger: BASE } as never,
    reader,
    { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) } as never,
  ) as Promise<Record<string, unknown>>;

/** The buyer's payment under H, which consumed the entry's nonce. */
const ACT: Tx = { name: "act", signer: "buyer", consumed: true, ledger: 110 };
/** A transfer of the buyer's under H to another account, which did not consume it. */
const ELSE: Tx = { name: "else", signer: "buyer", consumed: false, ledger: 110, elsewhere: true };
/** A transfer of the buyer's under H to another account, which consumed it: no act, the nonce's consumer. */
const TAKER: Tx = { name: "taker", signer: "buyer", consumed: true, ledger: 110, elsewhere: true };
/** A later transaction of the buyer's. */
const LATE: Tx = { name: "late", signer: "buyer", consumed: false, ledger: 112, elsewhere: true };

/** The RPC of `txs`, whose first events page lists `first` with its event's id as the cursor and whose next is out of its form. */
function brokenSecondPage(txs: readonly Tx[], first: Tx): StellarReader {
  const r = readerOf(txs);
  return {
    ...r,
    events: async (q) =>
      q.cursor === undefined
        ? { events: [eventOf(first)], cursor: eventOf(first).id, oldestLedger: BASE, latestLedger: LATEST }
        : ({ events: {}, oldestLedger: BASE, latestLedger: LATEST } as never),
  };
}

describe("x402/exact/stellar/precondition: a failure after the search read a page keeps what was read (read-status.md rule 19)", () => {
  it("an act on the first page, then a page out of the reader's form: settled on the act", async () => {
    expect(await read(brokenSecondPage([ACT], ACT))).toMatchObject({ state: "settled", transaction: hashOf("act"), presented: "yes" });
  });

  it("a page out of the reader's form after a page was read: pending, search-incomplete, held at that page", async () => {
    expect(await read(brokenSecondPage([ELSE], ELSE))).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      search: { position: stellarPosition(110, 1) },
    });
  });

  it("a candidate's getTransaction the RPC fails after the page that lists it: the act before it settles, and otherwise the search holds at it", async () => {
    const failing = (txs: readonly Tx[]): StellarReader => {
      const r = readerOf(txs);
      return { ...r, transaction: async (h) => (h === hashOf("late") ? Promise.reject(new ReaderError("transport")) : r.transaction(h)) };
    };
    expect(await read(failing([ACT, LATE]))).toMatchObject({ state: "settled", transaction: hashOf("act") });
    expect(await read(failing([ELSE, LATE]))).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      search: { position: stellarPosition(112, 1) },
    });
  });
});

describe("x402/exact/stellar/precondition: a search read through answers its position at the latest closed ledger", () => {
  it("the next call resumes there, past an RPC's retention above the search's start, and a node behind it holds it", async () => {
    const first = await read(readerOf([], { latest: LATEST - 10 }));
    expect(first).toStrictEqual({ state: "pending", reason: "instrument-live", search: { position: lastPositionOf(LATEST - 10) }, foreign: [] });
    // Its retention now starts above the ledger the sale was issued at: read from there, the search reads no history.
    const resumed = await read(readerOf([], { latest: LATEST, oldest: LATEST - 10 }), first["search"]);
    expect(resumed).toStrictEqual({ state: "pending", reason: "instrument-live", search: { position: lastPositionOf(LATEST) }, foreign: [] });
    // A node of the RPC's pool that has not closed the ledger the search resumes from reads nothing past it.
    const behind = await read(readerOf([], { latest: LATEST - 11, oldest: LATEST - 20 }), first["search"]);
    expect(behind).toStrictEqual({ state: "pending", reason: "search-incomplete", search: { position: lastPositionOf(LATEST - 10) }, foreign: [] });
  });

  it("carries the transaction that consumed the entry's nonce, which the next call reads again: never instrument-live", async () => {
    const first = await read(readerOf([TAKER], { latest: LATEST - 10 }));
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { position: lastPositionOf(LATEST - 10), found: hashOf("taker") } });
    const resumed = await read(readerOf([TAKER]), first["search"]);
    expect(resumed).toMatchObject({ state: "pending", reason: "search-incomplete", search: { position: lastPositionOf(LATEST), found: hashOf("taker") } });
  });
});
