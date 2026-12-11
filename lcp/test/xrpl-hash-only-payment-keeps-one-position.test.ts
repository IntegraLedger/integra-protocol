// mpp/charge/xrpl's read of a payment presented by its hash alone, which the lookup by hash finds more than 16 ranges
// past the issue ledger, validated with a `tec` result, through a server whose `account_tx` pages cover 1,000 ledgers
// each, so that its answer waits for the search. The read alternated for ever: a call given the lookup's position found
// the payment and answered a position of the search of `account_tx`;
// the next call, given that position, looked the payment up again from the issue ledger, found nothing in 16 ranges,
// and answered the lookup's position again, so the search never read past what one call reads (read-status rule 19).
// Every position of the search of `account_tx` now carries the range in which the lookup found the payment (`looked`),
// and the next call looks it up again from there. The payment is the vector file's (mpp-charge-xrpl.json); the server
// is constructed.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { chargeXrpl, type MppChallenge } from "../src/mpp.js";
import type { XrplCursor, XrplReader, XrplStatus } from "../src/xrpl.js";
import { challengeStating, unchecked } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

const XR = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-xrpl.json", import.meta.url), "utf8"));
const FROM = 900;
/** The placed challenge, stating the issue ledger `FROM` as its position at issue. */
const placed = challengeStating(XR.place.expect as MppChallenge & { id: string }, FROM);
const PAYER = XR.V3.expectReference.signed.account as string;
/**
 * The payment, validated with `tecPATH_DRY`, which took its sequence number and moved nothing, in the range of the
 * lookup's 21st call of `tx`, past the 16 one read asks.
 */
const AT = FROM + 20 * 1001 + 5;
const VALIDATED = AT + 100;
const PAYMENT = landed(XR.V3.blob, { ledgerIndex: AT, result: "tecPATH_DRY" });

/** The server, and what each call asked of it: the ranges of `tx`, and the first ledger of each `account_tx` page. */
function serverOf(): { reader: XrplReader; ranges: number[][]; pages: number[][] } {
  const ranges: number[][] = [];
  const pages: number[][] = [];
  const reader = xrplReader({
    server: async () => {
      ranges.push([]);
      pages.push([]);
      return { validated: VALIDATED, completeLedgers: `1-${VALIDATED}` };
    },
    tx: async (h, range) => {
      if (range !== null) ranges.at(-1)!.push(range.min);
      if (h !== PAYMENT.hash) return { notFound: true, searchedAll: true };
      return range === null || (AT >= range.min && AT <= range.max) ? PAYMENT : { notFound: true, searchedAll: true };
    },
    accountTx: async (a, range, marker) => {
      const from = marker?.ledger ?? range.min;
      pages.at(-1)!.push(from);
      const to = Math.min(from + 999, range.max);
      return {
        transactions: a === PAYER && AT >= from && AT <= to ? [PAYMENT] : [],
        min: range.min,
        max: range.max,
        ...(to < range.max ? { marker: { ledger: to + 1, seq: 0 } } : {}),
      };
    },
    // The payer's account before the issue ledger, at sequence 7, and after the payment took it, at 8.
    accountInfo: async (a, ledger) =>
      a === PAYER
        ? { sequence: ledger === FROM - 1 ? 7 : 8, tickets: 0, ledgerIndex: typeof ledger === "number" ? ledger : ledger === "validated" ? VALIDATED : VALIDATED + 1 }
        : { notFound: true, ledgerIndex: VALIDATED },
  });
  return { reader, ranges, pages };
}

it("finds the payment, then reads the search on from each position, the lookup never started again, to its end", async () => {
  const ref = await chargeXrpl.reference({ challenge: placed, payload: { type: "hash", hash: PAYMENT.hash } }, placed);
  if ("refused" in ref) throw new Error(ref.code);
  const { reader, ranges, pages } = serverOf();
  const answers: XrplStatus[] = [];
  let search: XrplCursor | undefined;
  do {
    const a = await chargeXrpl.status(ref, reader, { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
    answers.push(a);
    search = a.state === "pending" ? a.search : undefined;
  } while (search !== undefined && answers.length < 8);
  const lookedAt = FROM + 20 * 1001;
  // The search read whole, and the payer's account moved by exactly the one sequence number its pages counted, which
  // proves absence (read-status rule 25): the payment's own failed result consumed its sequence number.
  expect(answers.map((a) => (a.state === "pending" ? [a.state, a.reason, unchecked(a).search] : [a.state, "reason" in a ? a.reason : undefined, "transaction" in a ? a.transaction : undefined]))).toStrictEqual([
    ["pending", "search-incomplete", { ledger: FROM + 16 * 1001, lookup: true }],
    ["pending", "search-incomplete", { ledger: FROM + 16 * 1000, seq: 0, found: PAYMENT.hash, counted: { sequence: 0, tickets: 0 }, looked: lookedAt, end: 21025 }],
    ["failed", "transaction-failed", PAYMENT.hash],
  ]);
  // The lookup read its ranges once, from the issue ledger, and each call after it asked only the range that found the
  // payment; the search's pages went on from where the call before left them.
  expect(ranges).toStrictEqual([
    Array.from({ length: 16 }, (_, k) => FROM + k * 1001),
    [16, 17, 18, 19, 20].map((k) => FROM + k * 1001),
    [lookedAt],
  ]);
  expect(pages[1]![0]).toBe(FROM);
  expect(pages[2]![0]).toBe(FROM + 16 * 1000);
});
