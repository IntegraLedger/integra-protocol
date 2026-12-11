// The read of an XRPL payment whose option states no position at issue (read-status rule 18): it was `unparseable`, with
// nothing read. The payment is found by the hash presented, over no range; the payer's account_tx is listed from the
// first ledger of the latest run of ledgers the server holds; and no absence is proven. V2 of x402-exact-xrpl.json,
// presented under its option, which states none; the rows of read.unstated, in xrpl-read.test.ts, hold the answers.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/index.js";
import { ReaderError } from "../src/evm.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import { xrplChargeStatus, type XrplCursor, type XrplLanded, type XrplReader, type XrplRef } from "../src/xrpl.js";
import { following, positionFor } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const query = { act: "payment", finality: "validated" } as const;
const unproven = { state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] };

/** V2's reference, its option stating no position. */
async function reference(): Promise<XrplRef> {
  const payment = { x402Version: 2, accepted: V.V2.accepted, payload: { signedTxBlob: V.V2.blob } };
  const ref = await exactXrpl.reference(payment as never, V.V2.accepted);
  if (isRefusal(ref)) throw new Error(ref.code);
  expect(ref).not.toHaveProperty("position");
  return ref;
}

/** A server whose `account_tx` calls land in `asked` as their range, its other members `over`'s. */
function serving(asked: string[], over: Partial<XrplReader> = {}): XrplReader {
  return xrplReader({
    tx: async (_h, range) => {
      asked.push(range === null ? "tx" : `tx ${range.min}-${range.max}`);
      return { notFound: true, searchedAll: false };
    },
    accountTx: async (_a, range) => {
      asked.push(`account_tx ${range.min}-${range.max}`);
      return { transactions: [], min: range.min, max: range.max };
    },
    // Sequence 8: the signed Sequence 7 is taken.
    accountInfo: async (_a, ledger) => ({ sequence: 8, tickets: 0, ledgerIndex: ledger === "validated" ? 1000 : 1001 }),
    ...over,
  });
}

describe("x402/exact/xrpl: the listing of a read with no position at issue", () => {
  it.each([
    ["1-1000", 1],
    ["100-400,700-1000", 700],
    ["100-400,401-699,700-1000", 100],
  ])("a server that holds %s lists the payer's transactions from ledger %i", async (completeLedgers, from) => {
    const asked: string[] = [];
    const answer = await exactXrpl.status(await reference(), serving(asked, { server: async () => ({ validated: 1000, completeLedgers }) }), query);
    expect(asked).toEqual(["tx", `account_tx ${from}-1000`]);
    // The Sequence is taken by a transaction the listing does not show: never failed, and no range left.
    expect(answer).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
  });

  it("a server that holds no ledger lists nothing: absence-unproven, never history-gap", async () => {
    const asked: string[] = [];
    const reader = serving(asked, {
      server: async () => ({ validated: 1000, completeLedgers: "empty" }),
      accountInfo: async (_a, ledger) => ({ notFound: true, ledgerIndex: ledger === "validated" ? 1000 : 1001 }),
    });
    expect(await exactXrpl.status(await reference(), reader, query)).toEqual(unproven);
    expect(asked).toEqual(["tx"]);
  });

  // Such a search fixed an end, which bounds a `failed` it never answers, so that a caller that kept the position it
  // was given where a later answer gave none never read above it.
  it("fixes no end: the payer's retry that lands after it was first read settles", async () => {
    const copy = landed(V.read.rows.find((r: { case: string }) => r.case.startsWith("a re-signed copy")).landed, { ledgerIndex: 1020, delivered: "1000000" });
    const at = (validated: number, accountTx: XrplReader["accountTx"]): XrplReader =>
      serving([], {
        server: async () => ({ validated, completeLedgers: `1-${validated}` }),
        accountInfo: async (_a, ledger) => ({ sequence: 8, tickets: 0, ledgerIndex: ledger === "validated" ? validated : validated + 1 }),
        accountTx,
      });
    const first = await exactXrpl.status(
      await reference(),
      at(1000, async (_a, range, marker) => {
        if (marker !== undefined) throw new ReaderError("transport", "rate limited");
        return { transactions: [], min: range.min, max: range.max, marker: { ledger: 500, seq: 0 } };
      }),
      query,
    );
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { ledger: 500, seq: 0 } });
    const search = (first as { search: XrplCursor }).search;
    const listed = at(1030, async (_a, range) => ({ transactions: range.max >= 1020 ? [copy] : [], min: range.min, max: range.max }));
    expect(await exactXrpl.status(await reference(), listed, { ...query, search })).toMatchObject({ state: "settled", transaction: copy.hash });
  });

  it("resumes at the earliest ledger the server still lists where it has dropped the position given", async () => {
    const asked: string[] = [];
    const reader = serving(asked, { server: async () => ({ validated: 1000, completeLedgers: "700-1000" }) });
    await exactXrpl.status(await reference(), reader, { ...query, search: positionFor(await reference(), { ledger: 650, seq: 3 }) });
    expect(asked).toEqual(["tx", "account_tx 700-1000"]);
  });
});

describe("mpp/charge/xrpl: a payment presented by its hash alone, its challenge stating no position at issue", () => {
  const H = `0x${V.V2.expectTxJson.InvoiceID.toLowerCase()}` as XrplRef["h"];
  const ref: XrplRef = { network: "xrpl:1", transaction: txHash(V.V2.blob), h: H, payee: V.V2.accepted.payTo };

  it("is looked up by its hash over no range, and settles where the server finds it", async () => {
    const asked: string[] = [];
    const reader = serving(asked, {
      tx: async (h, range) => {
        asked.push(range === null ? "tx" : `tx ${range.min}-${range.max}`);
        return h === ref.transaction ? landed(V.V2.blob, { delivered: "1000000" }) : { notFound: true, searchedAll: false };
      },
    });
    expect(await xrplChargeStatus(ref, reader, query)).toMatchObject({ state: "settled", transaction: ref.transaction, presented: "yes" });
    expect(asked[0]).toBe("tx");
  });

  it("not found: absence-unproven, never not-found, with no range left", async () => {
    const asked: string[] = [];
    expect(await xrplChargeStatus(ref, serving(asked), query)).toEqual(unproven);
    expect(asked).toEqual(["tx"]);
  });

  it("a search held at a page is read on by the next call, which looks the payment up over no range again", async () => {
    const asked: string[] = [];
    // The payment landed with a tec result, which answers only once the search is read whole: each call looks it up by
    // its hash, and the second reads it again first, as the transaction that took the instrument.
    const reader = (pages: XrplReader["accountTx"]): XrplReader =>
      serving(asked, {
        tx: async (_h, range) => {
          asked.push(range === null ? "tx" : `tx ${range.min}-${range.max}`);
          return landed(V.V2.blob, { result: "tecPATH_DRY" });
        },
        accountTx: pages,
      });
    const first = await xrplChargeStatus(
      ref,
      reader(async (_a, range, marker) => {
        if (marker !== undefined) throw new ReaderError("transport", "rate limited");
        return { transactions: [], min: range.min, max: range.max, marker: { ledger: 500, seq: 0 } };
      }),
      query,
    );
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { ledger: 500, seq: 0, looked: 0 } });
    const next = await xrplChargeStatus(ref, reader(async (_a, range) => ({ transactions: [], min: range.min, max: range.max })), {
      ...query,
      search: (first as { search: XrplCursor }).search,
    });
    expect(next).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
    expect(asked).toEqual(["tx", "tx", "tx"]);
  });
});

// At coverage `none` the position at issue bounds nothing: it is only where the search of a channel the ledger does not
// show starts. With none stated, that search lists from the first ledger of the latest run the server holds, and a create
// it does not hold is no absence; the create found is placed against the agreement the option states. The channel and its
// create are x402-upto-xrpl.json's.
describe("x402/upto/xrpl: a reference that states no position at issue", () => {
  const U = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
  const CREATE = landed(U.create.blob, { createdChannels: [U.create.channel] });

  /** fixed.P's reference, its option stating no position, and the agreement settled by ledger 950 unless `agreed` is null. */
  async function channelRef(agreed: number | null = 950) {
    const option = agreed === null ? U.fixed.O : following(U.fixed.O, agreed);
    const ref = await uptoXrpl.reference({ ...U.fixed.P, accepted: option }, option);
    if (isRefusal(ref)) throw new Error(ref.code);
    expect(ref).not.toHaveProperty("position");
    return ref;
  }
  const listing = (asked: string[], held: readonly XrplLanded[], completeLedgers = "1-1000"): XrplReader =>
    serving(asked, {
      server: async () => ({ validated: 1000, completeLedgers }),
      accountTx: async (_a, range) => {
        asked.push(`account_tx ${range.min}-${range.max}`);
        return { transactions: held, min: range.min, max: range.max };
      },
    });

  it("a channel since closed: its create, found in the payer's account_tx from the earliest ledger held, settles after its agreement", async () => {
    const asked: string[] = [];
    expect(await uptoXrpl.status(await channelRef(), listing(asked, [CREATE], "1-400,700-1000"), query)).toMatchObject({ state: "settled", transaction: CREATE.hash });
    expect(asked).toEqual(["account_tx 700-1000"]);
    expect(await uptoXrpl.status(await channelRef(null), listing([], [CREATE]), query)).toMatchObject({ state: "pending", reason: "agreement-unshown", transaction: CREATE.hash });
  });

  it("no create found: absence-unproven, never not-found, with no range left", async () => {
    const asked: string[] = [];
    expect(await uptoXrpl.status(await channelRef(), listing(asked, []), query)).toEqual(unproven);
    expect(asked).toEqual(["account_tx 1-1000"]);
    const none: string[] = [];
    expect(await uptoXrpl.status(await channelRef(), listing(none, [], "empty"), query)).toEqual(unproven);
    expect(none).toEqual([]);
  });

  it("resumes at the earliest ledger the server still lists where it has dropped the position given", async () => {
    const asked: string[] = [];
    const ref = await channelRef();
    await uptoXrpl.status(ref, listing(asked, [], "700-1000"), { ...query, search: positionFor(ref, { ledger: 650, seq: 3 }) });
    expect(asked).toEqual(["account_tx 700-1000"]);
  });
});
