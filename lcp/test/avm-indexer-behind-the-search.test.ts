// A page the Indexer answers from behind the round the Algorand search asks, where the caller gives no position, ends
// the search at that page, by `history-gap` (the profile x402-exact-algorand-note.md, rule 15; read-status rule 19). An endpoint that sends each call
// to one of several Indexers can answer a page from one behind another. A sub-range's first page from an Indexer whose
// `current-round` was not past the round the search was read through set `through` back to that round: the read asked
// the same page again until its 32-page bound and answered `pending`, `search-incomplete`, with no reason, at a
// position behind the one it began from, so the next call began there and did the same, never moving on and never
// answering `unreadable`. A later page below its sub-range's top, where the call began, held the search at its start
// with no reason in the same way. And a position given whose top was not past its round set `through` back to the top.
// The reference is x402-exact-algorand.json's V4 reference, its id past its last valid round, 67634796.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { avmStatus, type AvmIndexed, type AvmPage, type AvmReader, type AvmSearch } from "../src/avm.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-algorand.json", import.meta.url), "utf8"));
const REF = V.V4.reference;
const show = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

/** A transaction of the payer's that carries another note, as the Indexer lists one: what a page holds before H. */
const OTHER: AvmIndexed = {
  id: "X7QV2JEUBEZ3NXIEBSMWRJ4BPEYTBEJOLZGIPH5DAHNCQQ632LUA",
  confirmedRound: 67634760n,
  type: "pay",
  sender: REF.sender,
  authAddr: null,
  signature: "sig",
  note: new TextEncoder().encode("another note"),
  transfer: null,
  inner: [],
};

/**
 * An endpoint whose lookup of the id answers no transaction at round 67634900, past the id's last valid round, and
 * whose account pages `page` answers by the call's number; `asked` records each page's parameters.
 */
function endpoint(page: (n: number) => AvmPage): AvmReader & { asked: unknown[]; looked: number } {
  const asked: unknown[] = [];
  const r = {
    network: V.V4.readerNetwork,
    asked,
    looked: 0,
    transaction: async () => {
      r.looked++;
      return { currentRound: 67634900n, found: null };
    },
    head: async (): Promise<bigint> => {
      throw new Error("the listing reads no algod");
    },
    block: async (): Promise<Uint8Array | null> => {
      throw new Error("the listing reads no algod");
    },
    accountPage: async (_account: string, q: { minRound: bigint; maxRound?: bigint; next?: string }) => {
      asked.push(show(q));
      return page(asked.length);
    },
  };
  return r;
}

// The search through the Indexer's listing, which the read makes where the caller gives no position.
const query = (search?: AvmSearch) => ({ act: "payment", finality: "final", ...(search === undefined ? {} : { search }) }) as const;

it("a sub-range's first page from an Indexer behind the round the search was read through, where the call began: unreadable, history-gap, the page asked once", async () => {
  // Read through 67634800 by an earlier call; the page's Indexer is at 67634750 and lists nothing past it.
  const reader = endpoint(() => ({ currentRound: 67634750n, transactions: [] }));
  const a = await avmStatus(REF, reader, query({ through: 67634800n }));
  expect(show(a)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  expect(reader.asked).toEqual([{ minRound: "67634801" }]);
});

it("the same page after the search moved on in the call: pending, search-incomplete, held at the round it reached, never moved back", async () => {
  // An Indexer at 67634800 answers the first sub-range, its page and the empty page after it; the next sub-range's
  // first page comes from one at 67634750.
  const reader = endpoint((n) =>
    n === 1
      ? { currentRound: 67634800n, transactions: [OTHER], next: "p1" }
      : n === 2
        ? { currentRound: 67634800n, transactions: [] }
        : { currentRound: 67634750n, transactions: [] },
  );
  const a = await avmStatus(REF, reader, query());
  expect(show(a)).toEqual({ state: "pending", reason: "search-incomplete", search: { through: "67634800" }, rangeLeft: true, foreign: [] });
  expect(reader.asked).toEqual([{ minRound: "0" }, { minRound: "0", maxRound: "67634800", next: "p1" }, { minRound: "67634801" }]);
});

it("a later page below its sub-range's top, where the call began: unreadable, history-gap", async () => {
  const reader = endpoint(() => ({ currentRound: 67634799n, transactions: [] }));
  const a = await avmStatus(REF, reader, query({ through: 67634700n, top: 67634800n, next: "p1" }));
  expect(show(a)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  expect(reader.asked).toEqual([{ minRound: "67634701", maxRound: "67634800", next: "p1" }]);
});

it("a position given whose top is not past its round, which the search never writes: unreadable, unparseable, with nothing read", async () => {
  const reader = endpoint(() => ({ currentRound: 67634900n, transactions: [] }));
  const a = await avmStatus(REF, reader, query({ through: 67634800n, top: 67634750n }));
  expect(show(a)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  expect([reader.looked, reader.asked]).toEqual([0, []]);
});
