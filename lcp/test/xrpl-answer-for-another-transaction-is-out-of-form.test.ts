// An XRPL server asked `tx` for one transaction that answers another. The reads took the answer as the one asked: the
// read of a payment presented by its blob settled on the transaction answered, as did the read of the transaction a
// search position carries; the lookup of a payment presented by its hash alone took an answer validated outside the
// range asked to show the range without the payment, and so read every range "whole" and answered `not-found`; a
// close's read settled on the transaction it names from another's metadata; and a hash credential's fetch kept
// another transaction's blob as the one the payer broadcast. An answer for another transaction, by the hash the server
// names it by or by the hash its blob gives, is out of the reader's form: `unparseable`, ending the read where the call
// began (read-status rule 19), and `xrpl/unreadable` for the fetch. The transactions are the vectors' (x402-exact-xrpl.json,
// mpp-charge-xrpl.json); the servers are constructed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chargeXrpl, type MppChallenge, type MppCredential } from "../src/mpp.js";
import { xrplCloseStatus } from "../src/internal/xrpl-session.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import { xrplChargeStatus, type XrplLanded, type XrplReader } from "../src/xrpl.js";
import { issuedAt, positionFor, stating } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";

const load = (n: string) => JSON.parse(readFileSync(new URL(`../vectors/${n}`, import.meta.url), "utf8"));
const V = load("x402-exact-xrpl.json");
const XR = load("mpp-charge-xrpl.json");
const row = (start: string) => (V.read.rows as { case: string; presented: string; landed: string }[]).find((r) => r.case.startsWith(start))!;
/** The payment presented, V2's blob, and its copy signed again with another key: the payer's act carrying H to the payee. */
const PRESENTED = row("a re-signed copy").presented;
const COPY = landed(row("a re-signed copy").landed, { delivered: "1000000" });
/** The transaction that took V2's sequence number, paying another account. */
const TOOK = row("another payment took").landed;
const PAYER = V.V2.expectReference.signed.account as string;
const UNPARSEABLE = { state: "unreadable", reason: "unparseable", foreign: [] };

/** A server holding ledgers 1 to 1000, the payer's account at sequence 8, whose `account_tx` lists nothing. */
function serverOf(tx: XrplReader["tx"]): { reader: XrplReader; asked: string[] } {
  const asked: string[] = [];
  const reader = xrplReader({
    tx: async (h, range) => {
      asked.push(h);
      return tx(h, range);
    },
    accountInfo: async (a, ledger) =>
      a === PAYER ? { sequence: 8, tickets: 1, ledgerIndex: typeof ledger === "number" ? ledger : ledger === "validated" ? 1000 : 1001 } : { notFound: true, ledgerIndex: 1000 },
  });
  return { reader, asked };
}

async function readByBlob(reader: XrplReader, search?: { ledger: number; found: string }) {
  const option = stating(V.V2.accepted, 900);
  const payment = { x402Version: 2, accepted: option, payload: { signedTxBlob: PRESENTED } };
  const ref = await exactXrpl.reference(payment as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  return exactXrpl.status(ref, reader, { act: "payment", finality: "validated", ...(search === undefined ? {} : { search: positionFor(ref, search) }) });
}

describe("x402/exact/xrpl: a tx answer for another transaction than the one asked", () => {
  it("the presented payment's lookup answered with the payer's other act, by that act's own hash: unparseable, never settled on it", async () => {
    const { reader, asked } = serverOf(async (h) => (h === txHash(PRESENTED) ? COPY : { notFound: true, searchedAll: true }));
    expect(await readByBlob(reader)).toStrictEqual(UNPARSEABLE);
    expect(asked).toStrictEqual([txHash(PRESENTED)]);
  });

  it("the presented payment's lookup answered with another's blob under the hash asked: unparseable, never settled on it", async () => {
    const { reader, asked } = serverOf(async (h) => (h === txHash(PRESENTED) ? { ...COPY, hash: h } : { notFound: true, searchedAll: true }));
    expect(await readByBlob(reader)).toStrictEqual(UNPARSEABLE);
    expect(asked).toStrictEqual([txHash(PRESENTED)]);
  });

  it("the transaction the position carries answered with the payer's act: unparseable, never settled on it", async () => {
    const { reader, asked } = serverOf(async (h) => (h === txHash(TOOK) ? COPY : { notFound: true, searchedAll: true }));
    expect(await readByBlob(reader, { ledger: 995, found: txHash(TOOK) })).toStrictEqual(UNPARSEABLE);
    expect(asked).toStrictEqual([txHash(PRESENTED), txHash(TOOK)]);
  });
});

describe("mpp/charge/xrpl: a payment presented by its hash alone, its lookup answered with another transaction", () => {
  it("an answer validated outside the range asked, for another transaction, shows nothing of the range: unparseable at the first", async () => {
    const ref = { network: "xrpl:1" as const, transaction: "AB".repeat(32), h: XR.fixed.H, payee: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY", position: issuedAt(100) };
    const ranges: (readonly [number, number])[] = [];
    const reader = xrplReader({
      server: async () => ({ validated: 5000, completeLedgers: "1-5000" }),
      tx: async (_h, range) => {
        if (range !== null) ranges.push([range.min, range.max]);
        return landed(TOOK, { ledgerIndex: 5 });
      },
    });
    expect(await xrplChargeStatus(ref, reader, { act: "payment", finality: "validated" })).toStrictEqual(UNPARSEABLE);
    expect(ranges).toStrictEqual([[100, 1100]]);
  });
});

describe("a reported close: its transaction answered with another", () => {
  it("another transaction whose metadata deletes the channel: unparseable, never settled on the one asked", async () => {
    const channel = "CD".repeat(32);
    const asked = "EF".repeat(32);
    const looked: string[] = [];
    const reader = xrplReader({
      tx: async (h) => {
        looked.push(h);
        return { ...landed(TOOK), deletedChannels: [channel] } satisfies XrplLanded;
      },
    });
    const ref = { phase: "close" as const, network: "xrpl:1" as const, channel, transaction: asked, payee: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY" };
    expect(await xrplCloseStatus(ref, reader, { act: "payment", finality: "validated" })).toStrictEqual(UNPARSEABLE);
    expect(looked).toStrictEqual([asked]);
  });
});

describe("mpp/charge/xrpl fetchPresented: the hash credential's transaction answered with another", () => {
  const placed = XR.place.expect as MppChallenge & { id: string };
  const push: MppCredential = { challenge: placed, payload: { type: "hash", hash: XR.V3.expectReference.transaction } };
  const fetched = async (answer: (h: string) => XrplLanded) => {
    const looked: string[] = [];
    const reader = xrplReader({
      tx: async (h) => {
        looked.push(h);
        return answer(h);
      },
    });
    const out = await chargeXrpl.fetchPresented(push, reader);
    expect(looked).toStrictEqual([XR.V3.expectReference.transaction]);
    return out;
  };

  it("another transaction, by its own hash or under the hash asked: xrpl/unreadable, its blob never kept", async () => {
    expect(await fetched(() => landed(TOOK))).toStrictEqual({ refused: true, code: "xrpl/unreadable" });
    expect(await fetched((h) => ({ ...landed(TOOK), hash: h }))).toStrictEqual({ refused: true, code: "xrpl/unreadable" });
  });

  it("control: the transaction asked is kept", async () => {
    const out = await fetched(() => landed(XR.V3.blob));
    expect("refused" in out).toBe(false);
  });
});
