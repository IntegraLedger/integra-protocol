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
import { XRPL_MAX_PAGES, type XrplCursor, type XrplLanded, type XrplReader, type XrplStatus } from "../src/xrpl.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
/** The payer, V2's signed Account. */
const PAYER = V.V2.expectReference.signed.account as string;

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
  expect: unknown;
}

/**
 * A row read through its reader: the payer's account_tx one page holding the landed transaction, or, where `pages` is
 * given, the pages it serves.
 */
async function readRow(row: ReadRow, pages?: (l: XrplLanded | undefined) => XrplReader["accountTx"]): Promise<unknown> {
  const payment = { x402Version: 2, accepted: V.V2.accepted, payload: { signedTxBlob: row.presented } };
  const ref = await exactXrpl.reference(payment as never, V.V2.accepted);
  if ("refused" in ref) throw new Error(ref.code);
  const l =
    row.landed === undefined
      ? undefined
      : landed(row.landed, {
          ...(row.result === undefined ? { delivered: row.delivered ?? "1000000" } : { result: row.result }),
          ...(row.parent === undefined ? {} : { parent: row.parent }),
        });
  const validated = row.ledger ?? 1000;
  const at = (ledger: string) => (ledger === "validated" ? validated : validated + 1);
  const reader = xrplReader({
    server: async () => ({ validated, completeLedgers: `1-${validated}` }),
    tx: async (h) =>
      l !== undefined && h === txHash(row.presented) && row.presented === row.landed ? l : { notFound: true, searchedAll: true },
    // Only the payer's account answers: any other account's account_tx is empty, its account_info finds no
    // account and its tickets are absent, so a read of the wrong account changes the answer.
    accountTx:
      pages?.(l) ??
      (async (a, range) => ({ transactions: l === undefined || a !== PAYER ? [] : [l], min: range.min, max: range.max })),
    accountInfo: async (a, ledger) =>
      a === PAYER ? { sequence: row.accountSequence, ledgerIndex: at(ledger) } : { notFound: true, ledgerIndex: at(ledger) },
    ticket: async (a, _t, ledger) => ({ present: a === PAYER && row.ticketPresent, ledgerIndex: at(ledger) }),
  });
  return await exactXrpl.status({ ...ref, fromLedger: 900 }, reader, { act: "payment", finality: "validated" });
}

describe("x402-exact-xrpl.json read: the read by the instrument, its signer and its authority", () => {
  for (const row of rowsOf<ReadRow>(V.read.rows, "x402-exact-xrpl.json read.rows", { exact: 11 })) {
    it(row.case, async () => {
      expect(await readRow(row)).toStrictEqual(row.expect);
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
      return { transactions: l === undefined || a !== PAYER ? [] : [l], min: range.min, max: range.max, marker: "next" };
    };
    expect(await readRow(row, onePage)).toStrictEqual(row.expect);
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
   * A server holding `txs` of the payer's account, as of the row: `account_tx` serves `per` transactions a page, every
   * page after a call's first failing where `onePage`, and `tx` answers each of them by its hash.
   */
  const serverOf = (row: ReadRow, txs: readonly XrplLanded[], per: number, onePage: boolean): XrplReader =>
    xrplReader({
      tx: async (h) => txs.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
      accountTx: async (a, range, marker) => {
        const listed = a === PAYER ? txs.filter((t) => t.ledgerIndex! >= range.min && t.ledgerIndex! <= range.max) : [];
        const k = marker === undefined ? 0 : Number(marker);
        if (onePage && k > 0) throw new ReaderError("transport", "rate limited");
        const more = listed.length > (k + 1) * per;
        return { transactions: listed.slice(k * per, (k + 1) * per), min: range.min, max: range.max, ...(more ? { marker: String(k + 1) } : {}) };
      },
      accountInfo: async (a, ledger) =>
        a === PAYER ? { sequence: row.accountSequence, ledgerIndex: ledger === "validated" ? 1000 : 1001 } : { notFound: true, ledgerIndex: 1000 },
      ticket: async (a, _t, ledger) => ({ present: a === PAYER && row.ticketPresent, ledgerIndex: ledger === "validated" ? 1000 : 1001 }),
    });
  /** The row's payment read through `reader` from no position, then from each position answered, until one gives none. */
  const resumed = async (row: ReadRow, reader: () => XrplReader): Promise<XrplStatus[]> => {
    const payment = { x402Version: 2, accepted: V.V2.accepted, payload: { signedTxBlob: row.presented } };
    const ref = await exactXrpl.reference(payment as never, V.V2.accepted);
    if ("refused" in ref) throw new Error(ref.code);
    const answers: XrplStatus[] = [];
    let search: XrplCursor | undefined;
    do {
      const a = await exactXrpl.status({ ...ref, fromLedger: 900 }, reader(), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
      answers.push(a);
      search = a.state === "pending" ? a.search : undefined;
    } while (search !== undefined && answers.length < 8);
    return answers;
  };
  /** The first call answers `search-incomplete` at `search`, and the call that resumes there answers as the control. */
  const expectResumed = (answers: readonly XrplStatus[], search: XrplCursor, control: XrplStatus | undefined): void => {
    expect(answers.map((a) => (a.state === "pending" ? [a.state, a.reason, a.search] : [a.state]))).toStrictEqual([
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
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 995, found: txs[0]!.hash }, control);
  });

  it("carries the payment's own copy validated with a tec result that only the search met: the resumed search answers transaction-failed", async () => {
    const row = rowOf("a re-signed copy");
    const txs = [landed(row.landed!, { result: "tecPATH_DRY" }), filler(row, 1, 995), filler(row, 2, 998)];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: txs[0]!.hash });
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 995, found: txs[0]!.hash }, control);
  });

  it(`carries it at the bound of ${XRPL_MAX_PAGES} pages a call, every page served`, async () => {
    const row = rowOf("another payment took");
    const txs = [landed(row.landed!, { ledgerIndex: 901, delivered: "1000000" }), ...Array.from({ length: XRPL_MAX_PAGES + 1 }, (_, i) => filler(row, i + 1, 902 + i))];
    const [control] = await resumed(row, () => serverOf(row, txs, txs.length, false));
    expect(control).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: txs[0]!.hash });
    const last = txs[XRPL_MAX_PAGES - 1]!.ledgerIndex!;
    expectResumed(await resumed(row, () => serverOf(row, txs, 1, false)), { ledger: last, found: txs[0]!.hash }, control);
  });

  it("holds the position at the ledger of the last transaction read where a later page fails, so the act on that page settles the call that resumes", async () => {
    // The act is on the second page: a position past the last transaction read, as the ledger the search read to, skips it.
    const row = rowOf("a re-signed copy");
    const txs = [filler(row, 1, 960), filler(row, 2, 970), landed(row.landed!, { ledgerIndex: 995, delivered: "1000000" })];
    const [control] = await resumed(row, () => serverOf(row, txs, 2, false));
    expect(control).toMatchObject({ state: "settled", transaction: txs[2]!.hash, position: 995 });
    expectResumed(await resumed(row, () => serverOf(row, txs, 2, true)), { ledger: 970 }, control);
  });
});

// rippled's answers to one read, recorded from a public testnet server on API version 2
// (fixtures/xrpl-account-tx-refused.json). The server holds ledgers from 22448033 and refuses `account_tx` from the
// reference's fromLedger, 22406573, with `lgrIdxMalformed`; the reader rejects that refusal with `ReaderError` of kind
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
    ticket: async () => {
      throw new Error("not recorded");
    },
    channel: async () => {
      throw new Error("not recorded");
    },
  };

  it("answers unreadable history-gap, so a caller reads a server that holds the history", async () => {
    const answer = await exactXrpl.status(R.reference, reader, { act: "agreement", finality: "validated", after: R.reference.fromLedger });
    expect(sent).toStrictEqual(["server_info", "tx", "account_info", "account_tx"]);
    expect(answer).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
