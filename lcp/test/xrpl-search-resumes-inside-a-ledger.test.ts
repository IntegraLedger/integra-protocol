// The x402/exact/xrpl search across calls (read-status rule 19), on two faults the search's position could not pass.
//
// One ledger that holds more of the payer's transactions than the pages one call reads: the position named a ledger
// alone, so each call resumed at that ledger's first transaction, read the same pages, and answered the same position,
// `pending` for ever. rippled's `account_tx` marker names the next transaction by its ledger and its index in that
// ledger (`{ledger, seq}`, rippled's AccountTx.cpp), a place in the ledger that every server holding it gives alike: the
// position now carries it, so the next call reads on from that transaction.
//
// The transaction that took the instrument, carried by the position, which the server never returns, while the
// validated ledger advances: each call read the new ledgers, moved the position on, and answered `pending`, the fault
// never surfacing. Its read is the first the search makes, so the call that begins at it ends there: `unreadable` by
// its reason.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import { XRPL_MAX_PAGES, type XrplCursor, type XrplLanded, type XrplReader, type XrplStatus } from "../src/xrpl.js";
import { stating } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const PAYER = V.V2.expectReference.signed.account as string;
type Row = { case: string; presented: string; landed: string; accountSequence: number };
const rowOf = (words: string): Row => (V.read.rows as Row[]).find((r) => r.case.startsWith(words))!;
/** The row's blob at another Sequence and with another InvoiceID: the payer's transaction that neither carries H nor takes the instrument. */
const filler = (row: Row, i: number, ledgerIndex: number): XrplLanded =>
  landed(row.landed.replace("2400000007", `24${(16 + i).toString(16).padStart(8, "0").toUpperCase()}`).replace("5011FD9A", "5011FE9A"), {
    ledgerIndex,
    delivered: "1",
  });

/**
 * A server holding `txs` of the payer's account, its validated ledger `validated()`, whose `account_tx` serves one
 * transaction a page and answers a marker as rippled does: the ledger and the index in that ledger of the first
 * transaction it did not return, from which a call given it resumes.
 */
function serverOf(row: Row, txs: readonly XrplLanded[], validated: () => number, over: Partial<XrplReader> = {}): XrplReader {
  const placed = txs.map((t, i) => ({ t, seq: txs.slice(0, i).filter((u) => u.ledgerIndex === t.ledgerIndex).length }));
  return xrplReader({
    server: async () => ({ validated: validated(), completeLedgers: `1-${validated()}` }),
    tx: async (h) => txs.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
    accountTx: async (a, range, marker) => {
      const from = marker === undefined ? { ledger: range.min, seq: 0 } : marker;
      const listed = a !== PAYER ? [] : placed.filter(({ t, seq }) => t.ledgerIndex! <= range.max && (t.ledgerIndex! > from.ledger || (t.ledgerIndex === from.ledger && seq >= from.seq)) && t.ledgerIndex! >= range.min);
      const next = listed[1];
      return {
        transactions: listed.slice(0, 1).map(({ t }) => t),
        min: range.min,
        max: range.max,
        ...(next === undefined ? {} : { marker: { ledger: next.t.ledgerIndex!, seq: next.seq } }),
      };
    },
    accountInfo: async (a, ledger) =>
      a === PAYER ? { sequence: row.accountSequence, tickets: 0, ledgerIndex: typeof ledger === "number" ? ledger : validated() } : { notFound: true, ledgerIndex: validated() },
    ...over,
  });
}

/** The row's payment read from no position, then from each position answered, at most `calls` calls. */
async function resumed(row: Row, reader: () => XrplReader, calls: number): Promise<XrplStatus[]> {
  const option = stating(V.V2.accepted, 900);
  const payment = { x402Version: 2, accepted: option, payload: { signedTxBlob: row.presented } };
  const ref = await exactXrpl.reference(payment as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  const answers: XrplStatus[] = [];
  let search: XrplCursor | undefined;
  do {
    const a = await exactXrpl.status(ref, reader(), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
    answers.push(a);
    search = a.state === "pending" ? a.search : undefined;
  } while (search !== undefined && answers.length < calls);
  return answers;
}

describe("x402/exact/xrpl: one ledger holding more of the payer's transactions than one call's pages", () => {
  it(`settles on the act a call past the bound of ${XRPL_MAX_PAGES} pages reads, every transaction in ledger 950`, async () => {
    const row = rowOf("a re-signed copy");
    const act = landed(row.landed, { ledgerIndex: 950, delivered: "1000000" });
    const txs = [...Array.from({ length: XRPL_MAX_PAGES + 2 }, (_, i) => filler(row, i + 1, 950)), act];
    const answers = await resumed(row, () => serverOf(row, txs, () => 1000), 4);
    expect(answers.map((a) => a.state)).toStrictEqual(["pending", "settled"]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", search: { ledger: 950, seq: XRPL_MAX_PAGES } });
    expect(answers[1]).toMatchObject({ state: "settled", transaction: act.hash, position: 950 });
  });
});

describe("x402/exact/xrpl: the transaction that took the instrument, carried, which the server never returns", () => {
  it("answers unreadable by its read's reason at the first call that carries it, the validated ledger advancing", async () => {
    const row = rowOf("another payment took");
    const took = landed(row.landed, { ledgerIndex: 960, delivered: "1000000" });
    const txs = [took, ...Array.from({ length: XRPL_MAX_PAGES }, (_, i) => filler(row, i + 1, 970 + i))];
    let validated = 1000;
    const reader = (): XrplReader => {
      validated += 10;
      const served = serverOf(row, txs, () => validated);
      return { ...served, tx: async (h, r) => (h === took.hash ? Promise.reject(new ReaderError("transport", "never returned")) : served.tx(h, r)) };
    };
    const answers = await resumed(row, reader, 5);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", search: { found: took.hash } });
    expect(answers.slice(1)).toStrictEqual([{ state: "unreadable", reason: "transport", foreign: [] }]);
  });
});
