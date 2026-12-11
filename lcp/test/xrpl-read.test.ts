// Runs x402-exact-xrpl.json's read rows through x402/exact/xrpl's status: the read by the payer's instrument of a
// ticket, used and not yet used, a validated tec result, a re-signed copy, a delegated payment, an inner Batch payment, a payment the payee
// signed as the payer's Delegate, one that signs no LastLedgerSequence, and a partial payment; a lapse, and a sequence number another payment took, each read
// with the search read whole; then the re-signed copy through a server that serves one page a call, and searches resumed
// across calls, each against a control that serves every page. Every expected answer of the first block is the file's;
// the last block replays a server's recorded answers, its expected answer the profile's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import { XRPL_MAX_PAGES, xrplChargeStatus, type XrplCursor, type XrplLanded, type XrplReader, type XrplStatus } from "../src/xrpl.js";
import { ISSUE_HASH, issuedAt, stating, unchecked } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
/** The payer, V2's signed Account. */
const PAYER = V.V2.expectReference.signed.account as string;
/** V2's option as issued, stating the read rows' issue ledger, 900, as its position at issue (`read.position`). */
const OPTION = stating(V.V2.accepted, V.read.position);

interface ReadRow {
  case: string;
  presented: string;
  landed?: string;
  ledger?: number;
  result?: string;
  parent?: string;
  delivered?: string;
  accountSequence: number;
  ticketPresent: boolean;
  ticketCount: number;
  accountBefore: { sequence: number; tickets: number };
  expect: unknown;
  /** The answer where the option states no position at issue, where it is another. */
  unstated?: unknown;
}

/**
 * A row read through its reader: the payer's account_tx one page holding the landed transaction, or, where `pages` is
 * given, the pages it serves; its payment presented under `option`, where one is given.
 */
async function readRow(row: ReadRow, pages?: (l: XrplLanded | undefined) => XrplReader["accountTx"], option = OPTION): Promise<unknown> {
  const payment = { x402Version: 2, accepted: option, payload: { signedTxBlob: row.presented } };
  const ref = await exactXrpl.reference(payment as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  const l =
    row.landed === undefined
      ? undefined
      : landed(row.landed, {
          ...(row.result === undefined ? { delivered: row.delivered ?? "1000000" } : { result: row.result }),
          ...(row.parent === undefined ? {} : { parent: row.parent }),
        });
  const validated = row.ledger ?? 1000;
  const at = (ledger: string | number) => (typeof ledger === "number" ? ledger : ledger === "validated" ? validated : validated + 1);
  const reader = xrplReader({
    server: async () => ({ validated, completeLedgers: `1-${validated}` }),
    tx: async (h) =>
      l !== undefined && h === txHash(row.presented) && row.presented === row.landed ? l : { notFound: true, searchedAll: true },
    // Only the payer's account answers: any other account's account_tx is empty, its account_info finds no
    // account and its tickets are absent, so a read of the wrong account changes the answer.
    accountTx:
      pages?.(l) ??
      (async (a, range) => ({ transactions: l === undefined || a !== PAYER ? [] : [l], min: range.min, max: range.max })),
    // The account as it stood before the search's start, at ledger 899, and at the row's ledgers.
    accountInfo: async (a, ledger) =>
      a !== PAYER
        ? { notFound: true, ledgerIndex: at(ledger) }
        : ledger === 899
          ? { ...row.accountBefore, ledgerIndex: 899 }
          : { sequence: row.accountSequence, tickets: row.ticketCount, ledgerIndex: at(ledger) },
    ticket: async (a, _t, ledger) => ({ present: a === PAYER && row.ticketPresent, ledgerIndex: at(ledger) }),
  });
  return await exactXrpl.status(ref, reader, { act: "payment", finality: "validated" });
}

describe("x402-exact-xrpl.json read: the read by the instrument, its signer and its authority", () => {
  for (const row of rowsOf<ReadRow>(V.read.rows, "x402-exact-xrpl.json read.rows", { exact: 11 })) {
    it(row.case, async () => {
      expect(unchecked(await readRow(row))).toStrictEqual(row.expect);
    });
  }
});

// The reference of an option that states no position at issue was `unparseable`, and a landed payment was never named.
describe("x402-exact-xrpl.json read: the same rows where the option states no position at issue", () => {
  for (const row of rowsOf<ReadRow>(V.read.rows, "x402-exact-xrpl.json read.rows", { exact: 11 })) {
    it(row.case, async () => {
      expect(unchecked(await readRow(row, undefined, V.V2.accepted))).toStrictEqual(row.unstated ?? row.expect);
    });
  }
});

describe("x402/exact/xrpl read: the search's pages", () => {
  it("keeps each page as it is read: an act on a page read before one the server fails settles", async () => {
    // The search answered `unreadable` where a later page failed, so the act on a page it had read was never reached
    // through a server that serves one page a call, as a rate limit makes it.
    const row = (V.read.rows as ReadRow[]).find((r) => r.case.startsWith("a re-signed copy"))!;
    const onePage = (l: XrplLanded | undefined): XrplReader["accountTx"] => async (a, range, marker) => {
      if (marker !== undefined) throw new ReaderError("transport", "rate limited");
      return { transactions: l === undefined || a !== PAYER ? [] : [l], min: range.min, max: range.max, marker: { ledger: 995, seq: 0 } };
    };
    expect(await readRow(row, onePage)).toStrictEqual(row.expect);
  });

  it("answers the act the transaction the caller presents is, where the search's first page fails", async () => {
    // The presented transaction, looked up by its hash before the search, is read; the search's first page failing then
    // answered `unreadable`, hiding the act already read.
    const failing = (): XrplReader["accountTx"] => async () => {
      throw new ReaderError("transport", "rate limited");
    };
    const row = (V.read.rows as ReadRow[]).find((r) => r.case.startsWith("a ticket:"))!;
    expect(await readRow(row, failing)).toStrictEqual(row.expect);
    // A presented transaction the lookup does not find is nothing read: the failure is unreadable by its reason.
    const copy = (V.read.rows as ReadRow[]).find((r) => r.case.startsWith("a re-signed copy"))!;
    expect(await readRow(copy, failing)).toStrictEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  // The lookup by the hash presented, made before the search, found the payment's own copy with a tec result, which
  // decides nothing while the search is not whole; the search's first page failing then held the search at the ledger
  // it began at, `pending`, on every call, the fault never surfacing. The lookup moves the search nowhere (read-status
  // rule 19); the act it finds still settles (the test before).
  it("is unreadable by the page's reason where the lookup read a transaction that decides nothing and the search's first page fails", async () => {
    const failing = (): XrplReader["accountTx"] => async () => {
      throw new ReaderError("transport", "rate limited");
    };
    const row = (V.read.rows as ReadRow[]).find((r) => r.case.startsWith("a validated tec result"))!;
    expect(await readRow(row, failing)).toStrictEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });
});

// A search resumed across calls: each call keeps the pages it read and answers the position the next resumes from.
// The ledger holds a row's landed transaction and the payer's own fillers, each the row's blob with another Sequence and
// another InvoiceID, so that it neither carries H nor takes the instrument. A rate-limited server serves each call one
// page; the control serves every page, and the call that resumes must reach the control's answer.
describe("x402/exact/xrpl read: a search resumed across calls", () => {
  const rowOf = (words: string): ReadRow => (V.read.rows as ReadRow[]).find((r) => r.case.startsWith(words))!;
  const filler = (row: ReadRow, i: number, ledgerIndex: number): XrplLanded =>
    landed(
      row.landed!.replace("2400000007", `24${(16 + i).toString(16).padStart(8, "0").toUpperCase()}`).replace("5011FD9A", "5011FE9A"),
      { ledgerIndex, delivered: "1" },
    );
  /**
   * A server holding `txs` of the payer's account, as of the row: `account_tx` serves `per` transactions a page, its
   * marker the ledger and the index in that ledger of the first transaction it did not return, as rippled answers it,
   * every page after the reader's first failing where `onePage`, or answered with rippled's `tooBusy` error in place of
   * a page, out of the reader's form, where `onePage` is `out-of-form`; `tx` answers each of them by its hash; and
   * `account_info` answers the account as the row states it before the search's start, its Sequence moved by one for
   * each of `txs` validated at or below the ledger asked, each taking a sequence number.
   */
  const serverOf = (row: ReadRow, txs: readonly XrplLanded[], per: number, onePage: boolean | "out-of-form"): XrplReader => {
    const placed = txs.map((t, i) => ({ t, ledger: t.ledgerIndex!, seq: txs.slice(0, i).filter((u) => u.ledgerIndex === t.ledgerIndex).length }));
    let pages = 0;
    const at = (ledger: string | number): number => (typeof ledger === "number" ? ledger : ledger === "validated" ? 1000 : 1001);
    return xrplReader({
      tx: async (h) => txs.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
      accountTx: async (a, range, marker) => {
        if (pages++ > 0) {
          if (onePage === "out-of-form") return { error: "tooBusy", status: "error" } as never;
          if (onePage) throw new ReaderError("transport", "rate limited");
        }
        const from = marker ?? { ledger: range.min, seq: 0 };
        const listed = a !== PAYER ? [] : placed.filter((p) => p.ledger <= range.max && p.ledger >= range.min && (p.ledger > from.ledger || (p.ledger === from.ledger && p.seq >= from.seq)));
        const next = listed[per];
        return {
          transactions: listed.slice(0, per).map((p) => p.t),
          min: range.min,
          max: range.max,
          ...(next === undefined ? {} : { marker: { ledger: next.ledger, seq: next.seq } }),
        };
      },
      accountInfo: async (a, ledger) =>
        a === PAYER
          ? {
              sequence: row.accountBefore.sequence + txs.filter((t) => t.validated && t.ledgerIndex! <= at(ledger)).length,
              tickets: row.accountBefore.tickets,
              ledgerIndex: at(ledger),
            }
          : { notFound: true, ledgerIndex: at(ledger) },
      ticket: async (a, _t, ledger) => ({ present: a === PAYER && row.ticketPresent, ledgerIndex: at(ledger) }),
    });
  };
  /** The row's payment read through `reader` from no position, then from each position answered, until one gives none. */
  const resumed = async (row: ReadRow, reader: () => XrplReader): Promise<XrplStatus[]> => {
    const payment = { x402Version: 2, accepted: OPTION, payload: { signedTxBlob: row.presented } };
    const ref = await exactXrpl.reference(payment as never, OPTION);
    if ("refused" in ref) throw new Error(ref.code);
    const answers: XrplStatus[] = [];
    let search: XrplCursor | undefined;
    do {
      const a = await exactXrpl.status(ref, reader(), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
      answers.push(a);
      search = a.state === "pending" ? a.search : undefined;
    } while (search !== undefined && answers.length < 8);
    return answers;
  };
  /** The first call answers `search-incomplete` at `search`, and the call that resumes there answers as the control. */
  const expectResumed = (answers: readonly XrplStatus[], search: Omit<XrplCursor, "check">, control: XrplStatus | undefined): void => {
    expect(answers.map((a) => (a.state === "pending" ? [a.state, a.reason, unchecked(a).search] : [a.state]))).toStrictEqual([
      ["pending", "search-incomplete", search],
      [control?.state],
    ]);
    expect(answers.at(-1)).toStrictEqual(control);
  };

  it("carries the transaction a kept page met that took the sequence number: the resumed search answers instrument-consumed", async () => {
    // The search answered `search-incomplete` with a bare ledger past the transaction that took the instrument, so the
    // call that resumed read the rest whole, found the value consumed and nothing that took it, and answered no
    // position: the next call began again, and the read cycled, never `failed`.
    const row = rowOf("another payment took");
    const txs = [landed(row.landed!, { delivered: "1000000" }), filler(row, 1, 995), filler(row, 2, 998)];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toStrictEqual(row.expect);
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 998, seq: 0, found: txs[0]!.hash, counted: { sequence: 2, tickets: 0 }, end: 1000 }, control);
  });

  it("carries the payment's own copy validated with a tec result that only the search met: the resumed search answers transaction-failed", async () => {
    const row = rowOf("a re-signed copy");
    const txs = [landed(row.landed!, { result: "tecPATH_DRY" }), filler(row, 1, 995), filler(row, 2, 998)];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: txs[0]!.hash });
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 998, seq: 0, found: txs[0]!.hash, counted: { sequence: 2, tickets: 0 }, end: 1000 }, control);
  });

  it(`carries it at the bound of ${XRPL_MAX_PAGES} pages a call, every page served`, async () => {
    const row = rowOf("another payment took");
    const txs = [landed(row.landed!, { ledgerIndex: 901, delivered: "1000000" }), ...Array.from({ length: XRPL_MAX_PAGES + 1 }, (_, i) => filler(row, i + 1, 902 + i))];
    const [control] = await resumed(row, () => serverOf(row, txs, txs.length, false));
    expect(control).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: txs[0]!.hash });
    // The position is the first transaction the bound left unread, every one before it counted.
    const next = txs[XRPL_MAX_PAGES]!.ledgerIndex!;
    const position = { ledger: next, seq: 0, found: txs[0]!.hash, counted: { sequence: XRPL_MAX_PAGES, tickets: 0 }, end: 1000 };
    expectResumed(await resumed(row, () => serverOf(row, txs, 1, false)), position, control);
  });

  it("holds the position at the first transaction of a page the server fails, so the act on that page settles the call that resumes", async () => {
    // The act is on the second page: a position past the last transaction read, as the ledger the search read to, skips it.
    // The position is the marker that page was asked from, the act's own place in its ledger.
    const row = rowOf("a re-signed copy");
    const txs = [filler(row, 1, 960), filler(row, 2, 970), landed(row.landed!, { ledgerIndex: 995, delivered: "1000000" })];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toMatchObject({ state: "settled", transaction: txs[2]!.hash, position: 995 });
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 995, seq: 0, counted: { sequence: 2, tickets: 0 }, end: 1000 }, control);
  });

  // A page out of the reader's form after a page was read ends the search as a page the server fails does
  // (read-status rule 19): the search answered unreadable, unparseable, and discarded the pages it had read.
  it("answers the act a page read where a later page is out of the reader's form", async () => {
    const row = rowOf("a re-signed copy");
    const txs = [landed(row.landed!, { ledgerIndex: 960, delivered: "1000000" }), filler(row, 1, 970), filler(row, 2, 995)];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toMatchObject({ state: "settled", transaction: txs[0]!.hash, position: 960 });
    expect(await resumed(row, () => serverOf(row, txs, 2, "out-of-form"))).toStrictEqual([control]);
  });

  it("holds the search at a page out of the reader's form after a page was read, so the call that resumes reads it again", async () => {
    const row = rowOf("a re-signed copy");
    const txs = [filler(row, 1, 960), filler(row, 2, 970), landed(row.landed!, { ledgerIndex: 995, delivered: "1000000" })];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, "out-of-form")), { ledger: 995, seq: 0, counted: { sequence: 2, tickets: 0 }, end: 1000 }, control);
  });

  // A transaction a page answered out of the reader's form, its `validated` not a boolean, was an item the search could
  // not decode: carried past and never read again, so the act a server answered in its form one call later never
  // settled. It is the page out of the reader's form, which the call that resumes reads again (read-status rule 19).
  it("reads again a page whose transaction is out of the reader's form, and settles on the act it holds", async () => {
    const row = rowOf("a re-signed copy");
    const act = landed(row.landed!, { ledgerIndex: 970, delivered: "1000000" });
    const txs = [filler(row, 1, 960), act, filler(row, 2, 995), filler(row, 3, 998)];
    // The first call's server answers the act without `validated`.
    const first = serverOf(row, txs, 1, false);
    const flaky: XrplReader = {
      ...first,
      accountTx: async (a, range, marker) => {
        const p = await first.accountTx(a, range, marker);
        return { ...p, transactions: p.transactions.map((t) => (t.hash === act.hash ? ({ ...t, validated: undefined } as never) : t)) };
      },
    };
    const payment = { x402Version: 2, accepted: OPTION, payload: { signedTxBlob: row.presented } };
    const ref = await exactXrpl.reference(payment as never, OPTION);
    if ("refused" in ref) throw new Error(ref.code);
    const query = { act: "payment", finality: "validated" } as const;
    const answer = await exactXrpl.status(ref, flaky, query);
    // Held at the page out of form, the act's own place, the filler before it counted.
    expect(unchecked(answer)).toStrictEqual({ state: "pending", reason: "search-incomplete", search: { ledger: 970, seq: 0, counted: { sequence: 1, tickets: 0 }, end: 1000 }, rangeLeft: true, foreign: [] });
    const search = (answer as { search: XrplCursor }).search;
    expect(await exactXrpl.status(ref, serverOf(row, txs, 1, false), { ...query, search })).toMatchObject({
      state: "settled",
      transaction: act.hash,
    });
  });

  // A fault no call passes, inside the ledger a call resumes from: the call that began there read that ledger's first
  // page, failed the next, and answered `pending` at the ledger it began at, on every call (read-status rule 19).
  it("answers unreadable by the page's reason at the call that begins at a page no call can read, the call before it moving on", async () => {
    const row = rowOf("a re-signed copy");
    const bad = filler(row, 3, 970);
    const txs = [filler(row, 1, 960), filler(row, 2, 970), bad];
    const served = serverOf(row, txs, 1, false);
    const faulty: XrplReader = {
      ...served,
      accountTx: async (a, range, marker) => {
        const p = await served.accountTx(a, range, marker);
        if (p.transactions.some((t) => t.hash === bad.hash)) throw new ReaderError("too-large", "a transaction over the reader's bound");
        return p;
      },
    };
    const answers = await resumed(row, () => faulty);
    expect(answers.map(unchecked)).toStrictEqual([
      { state: "pending", reason: "search-incomplete", search: { ledger: 970, seq: 1, counted: { sequence: 2, tickets: 0 }, end: 1000 }, rangeLeft: true, foreign: [] },
      { state: "unreadable", reason: "too-large", foreign: [] },
    ]);
  });

  // The transaction that took the sequence number, carried by the position, which a server fails to return, or no
  // longer finds, on every call: once the pages reach the validated ledger, the call that reads no ledger past the one
  // it began from answered `pending` there, on every call (read-status rule 19). Its read is now the search's first, so
  // the call that carries it ends there.
  it("answers unreadable by its read's reason at the call that carries a transaction its read cannot return", async () => {
    const row = rowOf("another payment took");
    const took = landed(row.landed!, { ledgerIndex: 960, delivered: "1000000" });
    const txs = [took, filler(row, 1, 970), filler(row, 2, 995)];
    // One server for each run of calls, serving each run's first page alone.
    const withTook = (answer: XrplReader["tx"]): XrplReader => {
      const limited = serverOf(row, txs, 2, true);
      return { ...limited, tx: async (h, r) => (h === took.hash ? answer(h, r) : limited.tx(h, r)) };
    };
    const states = (answers: readonly XrplStatus[]) => answers.map((a) => (a.state === "pending" ? [a.state, a.reason, unchecked(a).search] : [a.state, "reason" in a ? a.reason : undefined]));
    const moving = [["pending", "search-incomplete", { ledger: 995, seq: 0, found: took.hash, counted: { sequence: 2, tickets: 0 }, end: 1000 }]];
    const failing = withTook(async () => {
      throw new ReaderError("transport", "rate limited");
    });
    expect(states(await resumed(row, () => failing))).toStrictEqual([...moving, ["unreadable", "transport"]]);
    const forgotten = withTook(async () => ({ notFound: true, searchedAll: false }));
    expect(states(await resumed(row, () => forgotten))).toStrictEqual([...moving, ["unreadable", "history-gap"]]);
  });
});

// A payment presented by its hash alone, issued 4,100 ledgers before the validated ledger, that never landed. rippled
// refuses `tx` over more than 1,000 ledgers past the first (excessiveLgrRange, rippled 3.4.1 `Tx.cpp`), and asked with
// no range it states no `searched_all`. The read answered pending, search-incomplete, on every call: it asked by the
// hash alone, so no answer showed the range searched, and absence was never shown.
describe("mpp/charge/xrpl read: a payment presented by its hash alone, issued more than 1,000 ledgers ago", () => {
  const FROM = 900;
  const VALIDATED = FROM + 4100;
  const ref = {
    network: "xrpl:1" as const,
    transaction: "AB".repeat(32),
    h: "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as const,
    payee: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY",
    position: issuedAt(FROM),
  };
  /** A server holding ledgers 1 to the validated one, which serves `served` `tx` calls a read and fails the rest. */
  const serverOf = (served: number): XrplReader => {
    let calls = 0;
    return xrplReader({
      server: async () => ({ validated: VALIDATED, completeLedgers: `1-${VALIDATED}` }),
      tx: async (_h, range) => {
        if (range === null) return { notFound: true, searchedAll: false };
        if (range.max - range.min > 1000) throw new ReaderError("transport", "excessiveLgrRange");
        if (++calls > served) throw new ReaderError("transport", "rate limited");
        return { notFound: true, searchedAll: true };
      },
    });
  };
  const read = async (served: number): Promise<XrplStatus[]> => {
    const answers: XrplStatus[] = [];
    let search: XrplCursor | undefined;
    do {
      const a = await xrplChargeStatus(ref, serverOf(served), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
      answers.push(a);
      search = a.state === "pending" && a.rangeLeft ? a.search : undefined;
    } while (search !== undefined && answers.length < 8);
    return answers;
  };

  it("shows it absent in ranges rippled serves, in one call or across calls through a server that serves two a read", async () => {
    const notFound = { state: "pending", reason: "not-found", search: { ledger: VALIDATED + 1, lookup: true }, rangeLeft: false, foreign: [] };
    expect((await read(Infinity)).map(unchecked)).toStrictEqual([notFound]);
    expect((await read(2)).map(unchecked)).toStrictEqual([
      { state: "pending", reason: "search-incomplete", search: { ledger: FROM + 2 * 1001, lookup: true }, rangeLeft: true, foreign: [] },
      { state: "pending", reason: "search-incomplete", search: { ledger: FROM + 4 * 1001, lookup: true }, rangeLeft: true, foreign: [] },
      notFound,
    ]);
  });

  // A server that does not hold the lookup's second range answers it not found without `searched_all` on every call:
  // the call that began at that range answered `pending` there, on every call (read-status rule 19). Where
  // `complete_ledgers` holds the range, as for a transaction the server knows that no validated ledger holds yet, the
  // answer stays `pending`, at that range on every call, with no range left: the next call makes the reads this one
  // made, and only a later validated ledger answers it otherwise (read-status rule 13). It stated range left there, so a
  // caller read it again at once, for ever.
  it("answers history-gap at the call that begins at a range the server does not hold, the call before it moving on", async () => {
    const gap = { min: FROM + 1001, max: FROM + 2001 };
    const reads = async (completeLedgers: string): Promise<XrplStatus[]> => {
      const reader = xrplReader({
        server: async () => ({ validated: VALIDATED, completeLedgers }),
        tx: async (_h, range) => ({ notFound: true, searchedAll: range === null || range.min !== gap.min }),
      });
      const answers: XrplStatus[] = [];
      let search: XrplCursor | undefined;
      do {
        const a = await xrplChargeStatus(ref, reader, { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
        answers.push(a);
        search = a.state === "pending" ? a.search : undefined;
      } while (search !== undefined && answers.length < 3);
      return answers;
    };
    const held = { state: "pending", reason: "search-incomplete", search: { ledger: gap.min, lookup: true }, rangeLeft: true, foreign: [] };
    expect((await reads(`1-${gap.min - 1},${gap.max + 1}-${VALIDATED}`)).map(unchecked)).toStrictEqual([held, { state: "unreadable", reason: "history-gap", foreign: [] }]);
    const waits = { ...held, rangeLeft: false };
    expect((await reads(`1-${VALIDATED}`)).map(unchecked)).toStrictEqual([waits, waits, waits]);
  });
});

// rippled's answers to one read, recorded from a public testnet server on API version 2
// (fixtures/xrpl-account-tx-refused.json). The server holds ledgers from 22448033 and refuses `account_tx` from the
// issue ledger, 22406573, the recording's `reference.fromLedger`, which the reference states as its position at issue,
// with `lgrIdxMalformed`; the reader rejects that refusal with `ReaderError` of kind
// `history`, as XrplReader documents. The expected answer is the profile x402-exact-xrpl's rule 14: complete_ledgers
// does not hold the issue ledger.
describe("x402/exact/xrpl read: a server that refuses account_tx below the ledgers it holds", () => {
  const R = JSON.parse(readFileSync(new URL("./fixtures/xrpl-account-tx-refused.json", import.meta.url), "utf8"));
  const sent: string[] = [];
  const rpc = async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    sent.push(method);
    const key = JSON.stringify({ method, params: [{ ...params, api_version: 2 }] });
    const c = R.calls.find((x: { request: unknown }) => JSON.stringify(x.request) === key);
    if (c === undefined) throw new Error(`no recorded answer for ${key}`);
    return c.answer.result;
  };
  const reader: XrplReader = {
    network: "xrpl:1",
    async server() {
      const info = (await rpc("server_info", {}))["info"] as { validated_ledger: { seq: number }; complete_ledgers: string; network_id: number };
      const validated = info.validated_ledger.seq;
      return { validated, completeLedgers: info.complete_ledgers, networkId: info.network_id };
    },
    async tx(hash, range) {
      const r = await rpc("tx", { transaction: hash, binary: true, ...(range ? { min_ledger: range.min, max_ledger: range.max } : {}) });
      if (r["error"] === "txnNotFound") return { notFound: true, searchedAll: r["searched_all"] === true };
      throw new ReaderError("malformed", String(r["error"]));
    },
    async accountTx(account, range) {
      const r = await rpc("account_tx", { account, ledger_index_min: range.min, ledger_index_max: range.max, binary: true, forward: true });
      if (r["error"] === "lgrIdxMalformed") throw new ReaderError("history", "account_tx: lgrIdxMalformed");
      throw new ReaderError("malformed", String(r["error"]));
    },
    async accountInfo(account, ledger) {
      const r = await rpc("account_info", { account, ledger_index: ledger });
      return { sequence: (r["account_data"] as { Sequence: number }).Sequence, ledgerIndex: r["ledger_index"] as number };
    },
    ledger: async () => {
      throw new Error("not recorded");
    },
    ticket: async () => {
      throw new Error("not recorded");
    },
    channel: async () => {
      throw new Error("not recorded");
    },
  };

  it("answers unreadable history-gap, so a caller reads a server that holds the history", async () => {
    const { fromLedger, ...keys } = R.reference;
    const answer = await exactXrpl.status({ ...keys, position: { number: fromLedger, hash: ISSUE_HASH } }, reader, { act: "agreement", finality: "validated" });
    expect(sent).toStrictEqual(["server_info", "tx", "account_info", "account_tx"]);
    expect(answer).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
