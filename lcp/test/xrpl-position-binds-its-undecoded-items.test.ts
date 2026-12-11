// A search position carries in `undecoded` the transactions the search could not decode, and while one stands it holds
// every answer of absence (read-status rule 19). The position's `check` left `undecoded` out, so a position given back
// with an item dropped was read as the read wrote it: with one dropped the answer named the other alone, and with every
// one dropped the read, its search read whole, answered `failed`, though a transaction it could not decode may be the
// act. `check` now binds them (the profile x402-exact-xrpl, rule 13): the position the read gives, given back as it is,
// names them again; with one dropped, or all, it is `unreadable`, `unparseable`.
//
// The ledger is constructed. V2, the payer's payment at Sequence 7, never lands; the payer's Payment without H takes
// Sequence 7 at ledger 990, the account's Sequence moving from 7 to 8 there, so the payment can land no more; and the
// payer's listing holds two transactions whose blobs do not decode, at ledgers 950 and 960, which take nothing from the
// account. The listing is whole, and the account's count shows it so.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import type { XrplCursor, XrplReader, XrplStatus } from "../src/xrpl.js";
import { ISSUE_HASH, stating } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";
import { resigned } from "./fixtures/xrpl-resign.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const PAYER = V.V2.expectReference.signed.account as string;
const rows = V.read.rows as { case: string; presented: string }[];
/** V2: the payer's Sequence 7, its LastLedgerSequence 1000. */
const V2 = rows.find((r) => r.case.startsWith("a lapse"))!.presented;
const FROM = 900;
/** The payer's Payment that carries no H, at Sequence 7: it takes the instrument. */
const OTHER = landed(resigned(V2.replace("5011FD9A", "5011FE9A")), { ledgerIndex: 990, delivered: "1000000" });
/** Two transactions of the payer's listing whose blobs do not decode. */
const JUNK = [landed("00", { ledgerIndex: 950 }), landed("0000", { ledgerIndex: 960 })];
const TXS = [...JUNK, OTHER];

/** The server: ledgers 1 to 1010 validated, the payer's Sequence 7 until ledger 990 and 8 from it. */
function server(): XrplReader {
  return xrplReader({
    server: async () => ({ validated: 1010, completeLedgers: "1-1010" }),
    ledger: async (index) => ({ ledgerIndex: index, hash: ISSUE_HASH }),
    tx: async (h) => TXS.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
    accountTx: async (account, range) => ({
      transactions: account === PAYER ? TXS.filter((t) => t.ledgerIndex! >= range.min && t.ledgerIndex! <= range.max) : [],
      min: range.min,
      max: range.max,
    }),
    accountInfo: async (account, ledger) => {
      const index = ledger === "validated" ? 1010 : ledger === "current" ? 1011 : ledger;
      return account === PAYER ? { sequence: index >= 990 ? 8 : 7, tickets: 0, ledgerIndex: index } : { notFound: true, ledgerIndex: index };
    },
  });
}

async function read(search?: XrplCursor): Promise<XrplStatus> {
  const option = stating(V.V2.accepted, FROM);
  const payment = { x402Version: 2, accepted: option, payload: { signedTxBlob: V2 } };
  const ref = await exactXrpl.reference(payment as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  return exactXrpl.status(ref, server(), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
}

const UNPARSEABLE = { state: "unreadable", reason: "unparseable", foreign: [] };
const NAMED = JUNK.map((t) => t.hash);

describe("x402/exact/xrpl: a search position binds the items it carries that the search could not decode", () => {
  it("the position the read gives carries both items, and given back as it is names both again", async () => {
    const first = await read();
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: NAMED, search: { undecoded: NAMED } });
    const again = await read((first as { search: XrplCursor }).search);
    expect(again).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: NAMED });
  });

  it("the position with one item dropped from its undecoded: unparseable", async () => {
    const at = ((await read()) as { search: XrplCursor }).search;
    expect(await read({ ...at, undecoded: [NAMED[1]!] })).toStrictEqual(UNPARSEABLE);
  });

  it("the position with every item dropped, which would answer failed: unparseable", async () => {
    const { undecoded: _undecoded, ...at } = ((await read()) as { search: XrplCursor }).search;
    expect(await read(at as XrplCursor)).toStrictEqual(UNPARSEABLE);
  });
});
