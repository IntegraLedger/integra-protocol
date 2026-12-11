// The search of x402/exact/stellar/precondition across pages and calls, on the constructed Stellar RPC of
// stellar-rpc.ts: what a failure after the search has read a page keeps (read-status.md rule 19), the position a
// search read through answers, from which the next call resumes near the head (the profile
// x402-exact-stellar-precondition.md, rule 15), and an item the search could not decode, which it reads on past.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stellarPosition, type StellarEventRow, type StellarReader } from "../src/stellar.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { BASE, ISSUED, LATEST, PAYEE, REF, eventOf, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (reader: StellarReader, search?: unknown) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), position: ISSUED } as never,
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
    expect(await read(brokenSecondPage([ACT], ACT))).toMatchObject({ state: "settled", transaction: hashOf(ACT), presented: "yes" });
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
      return { ...r, transaction: async (h) => (h === hashOf(LATE) ? Promise.reject(new ReaderError("transport")) : r.transaction(h)) };
    };
    expect(await read(failing([ACT, LATE]))).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
    expect(await read(failing([ELSE, LATE]))).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      search: { position: stellarPosition(112, 1) },
    });
  });

  // A transaction the events index listed that `getTransaction` answered NOT_FOUND was an item the search could not
  // decode: carried past and never read again, so the act an RPC's transactions served one call later never settled.
  it("a candidate whose getTransaction answers NOT_FOUND: the search ends at it, and the next call settles on the act", async () => {
    const lagging: StellarReader = {
      ...readerOf([ACT]),
      transaction: async () => ({ status: "NOT_FOUND", oldestLedger: BASE, latestLedger: LATEST }),
    };
    const first = await read(lagging);
    expect(first).toStrictEqual({ state: "pending", reason: "search-incomplete", search: { position: stellarPosition(110, 1) }, rangeLeft: true, foreign: [] });
    expect(await read(readerOf([ACT]), first["search"])).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
  });
});

// A fault no call passes, at the position a call resumes from: the call that began there read again the page or the
// candidate it ended at, failed it again, and answered `pending` at the position it began from, on every call
// (read-status.md rule 19).
describe("x402/exact/stellar/precondition: a read that ends the search where the call began is unreadable by its reason", () => {
  const held = (ledger: number) => ({ state: "pending", reason: "search-incomplete", search: { position: stellarPosition(ledger, 1) } });

  it("a page out of the reader's form after the page that lists the position the call began from", async () => {
    const first = await read(brokenSecondPage([ELSE], ELSE));
    expect(first).toMatchObject(held(110));
    expect(await read(brokenSecondPage([ELSE], ELSE), first["search"])).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("a candidate's getTransaction at the position the call began from: its rejection, or NOT_FOUND as history-gap, the RPC's transactions behind its events index among them", async () => {
    const answering = (late: StellarReader["transaction"]): StellarReader => {
      const r = readerOf([ELSE, LATE]);
      return { ...r, transaction: async (h) => (h === hashOf(LATE) ? late(h) : r.transaction(h)) };
    };
    const failing = answering(() => Promise.reject(new ReaderError("transport")));
    const first = await read(failing);
    expect(first).toMatchObject(held(112));
    expect(await read(failing, first["search"])).toStrictEqual({ state: "unreadable", reason: "transport", foreign: [] });
    const notHeld = answering(async () => ({ status: "NOT_FOUND", oldestLedger: BASE, latestLedger: LATEST }));
    expect(await read(notHeld, first["search"])).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // An RPC whose transactions are behind the ledger its events index lists the candidate in shows that it does not
    // hold what the read asked: history-gap, at the position the call began from, never pending with no reason.
    const behind = answering(async () => ({ status: "NOT_FOUND", oldestLedger: BASE, latestLedger: 111 }));
    expect(await read(behind, first["search"])).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});

describe("x402/exact/stellar/precondition: a search read through answers its position at the latest closed ledger", () => {
  it("the next call resumes there, past an RPC's retention above the search's start, and a node behind it is history-gap", async () => {
    const first = await read(readerOf([], { latest: LATEST - 10 }));
    expect(first).toStrictEqual({ state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST - 10) }, rangeLeft: false, foreign: [] });
    // Its retention now starts above the ledger the sale was issued at: read from there, the search reads no history.
    const resumed = await read(readerOf([], { latest: LATEST, oldest: LATEST - 10 }), first["search"]);
    expect(resumed).toStrictEqual({ state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST) }, rangeLeft: false, foreign: [] });
    // A node of the RPC's pool that has not closed the ledger the search resumes from reads nothing past it.
    // It does not hold what the read asks: history-gap at the position the call began from (read-status rule 19).
    const behind = await read(readerOf([], { latest: LATEST - 11, oldest: LATEST - 20 }), first["search"]);
    expect(behind).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  // A node of the RPC's pool that has not closed the ledger the sale was issued at, the search's start, answered
  // `unreadable`, `history-gap`, as though it lacked history. It has not reached the range the search reads: it reads
  // nothing, and the answer is pending with range left (read-status rules 18 and 19).
  it("a node whose latest closed ledger is below the ledger the sale was issued at: pending, with range left, never history-gap", async () => {
    const reader = readerOf([ACT], { latest: BASE - 1 });
    const events: unknown[] = [];
    const answer = await read({ ...reader, events: async (q) => (events.push(q), reader.events(q)) });
    expect(answer).toStrictEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
    expect(events).toStrictEqual([]);
  });

  it("an RPC whose events index answers below the ledger the search resumes from is history-gap there", async () => {
    const first = await read(readerOf([], { latest: LATEST - 10 }));
    // It has closed the ledgers past it; its events index has not reached the ledger the search resumes from.
    const ahead = readerOf([], { latest: LATEST, oldest: LATEST - 20 });
    const indexBehind: StellarReader = { ...ahead, events: async (q) => ({ ...(await ahead.events(q)), latestLedger: LATEST - 11 }) };
    expect(await read(indexBehind, first["search"])).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  // The nonce read consumed by a transfer to another account, the search read through: the search proves no absence
  // (the profile, rule 17), so the answer is absence-unproven, never instrument-consumed (read-status rules 24 and 25).
  it("carries the transaction that consumed the entry's nonce, which the next call reads again: never instrument-live", async () => {
    const first = await read(readerOf([TAKER], { latest: LATEST - 10 }));
    expect(first).toMatchObject({ state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST - 10), found: hashOf(TAKER) } });
    const resumed = await read(readerOf([TAKER]), first["search"]);
    expect(resumed).toMatchObject({ state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST), found: hashOf(TAKER) } });
  });
});

// The search was held at an item it could not decode: each call read the item's page again, and an RPC that serves one
// page a call, as a rate limit makes it, failed the page after it again, so the search never moved past the item and
// never read the act beyond it. Read on past the item, a call whose position carries it read the nonce as one read
// through and answered instrument-live, though the item may be the transaction that consumed it.
describe("x402/exact/stellar/precondition: an item the search could not decode, through an RPC that serves one page a call", () => {
  /** An event of the buyer's that does not decode: its topics are no `ScVal`s. */
  const UNDECODABLE: Tx = { name: "undecodable", signer: "buyer", consumed: false, ledger: 110 };
  const U: StellarEventRow = { ...eventOf(UNDECODABLE), topic: ["AAAA", "AAAA"] };
  const F: Tx = { name: "filler", signer: "buyer", consumed: false, ledger: 111, elsewhere: true };
  const G: Tx = { name: "another filler", signer: "buyer", consumed: false, ledger: 112, elsewhere: true };
  const LATER: Tx = { ...ACT, ledger: 112 };
  /** The RPC of `txs` and `U`: two events a page, each call's first page served and every later one failing. */
  const limited = (txs: readonly Tx[]): StellarReader => {
    const r = readerOf(txs);
    const all = [U, ...txs.map(eventOf)].sort((a, b) => a.id.localeCompare(b.id));
    let served = false;
    return {
      ...r,
      events: async (q) => {
        if (served) throw new ReaderError("transport", "rate limited");
        served = true;
        const listed = all.filter((e) => e.ledger >= q.fromLedger && e.ledger <= q.toLedger);
        const page = listed.slice(0, 2);
        return { events: page, ...(listed.length > 2 ? { cursor: page[1]!.id } : {}), oldestLedger: BASE, latestLedger: LATEST };
      },
    };
  };
  const past = { position: stellarPosition(111, 1), undecoded: [hashOf(UNDECODABLE)] };

  it("settles the act a page past the item on the next call, the position between them carrying the item", async () => {
    const first = await read(limited([F, LATER]));
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: past, undecoded: [hashOf(UNDECODABLE)] });
    expect(await read(limited([F, LATER]), first["search"])).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
  });

  it("with no act, the call that reads through past the item reads the nonce neither consumed nor unconsumed", async () => {
    const first = await read(limited([F, G]));
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: past });
    expect(await read(limited([F, G]), first["search"])).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      search: { position: lastPositionOf(LATEST), undecoded: [hashOf(UNDECODABLE)] },
      undecoded: [hashOf(UNDECODABLE)],
    });
  });
});

// The read took its start and its bound from what its caller gave, the reference's `fromLedger` and the query's `after`,
// apart from the option the agreement answers. It takes both from the position at issue the reference states, which
// `reference` takes from the option as the seller issued it (read-status rule 4): a caller written for the read that
// took them, adding `fromLedger` and writing `after` above the latest closed ledger, changes nothing.
describe("x402/exact/stellar/precondition: a caller that writes a position of its own", () => {
  it("the search reads from the issue ledger the reference states and settles on the act, never held by the query's after", async () => {
    const answer = await exactStellarPrecondition.status(
      { ...REF, payee: PAYEE.publicKey(), position: ISSUED, fromLedger: BASE } as never,
      readerOf([ACT]),
      { act: "payment", finality: "finalized", after: LATEST + 5 } as never,
    );
    expect(answer).toMatchObject({ state: "settled", transaction: hashOf(ACT), presented: "yes" });
  });
});
