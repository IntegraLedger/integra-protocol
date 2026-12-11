// What the XRPL reads at coverage `none` hold an agreement's own transaction to (the profile x402/upto/xrpl, rule 13):
// the payer's own Payment, its InvoiceID H's, validated at or below the ledger `server_info` states; what they answer
// where the server lacks the history it would be in; and a search position that names a step of a channel's thread,
// which decides nothing before this call reads that step.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encode } from "ripple-binary-codec";
import { isRefusal } from "../src/index.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import { mppInvoiceId } from "../src/xrpl.js";
import type { XrplReader, XrplStatus } from "../src/xrpl.js";
import type { XrplCursor, XrplLanded } from "../src/xrpl.js";
import { following, positionFor, stating } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

const U = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
const PAYER: string = U.create.txJson.Account;
const PAYEE: string = U.fixed.O.payTo;
const CHANNEL: string = U.create.channel;
const create = landed(U.create.blob, { ledgerIndex: 990, createdChannels: [CHANNEL] });

/** A Payment that carries H as MPP's `InvoiceID`, from the payer to the payee, with what `over` changes. */
const agreement = (over: object, at: Partial<XrplLanded> = {}): XrplLanded =>
  landed(
    encode({
      TransactionType: "Payment",
      Account: PAYER,
      Destination: PAYEE,
      Amount: "1",
      InvoiceID: mppInvoiceId(U.fixed.H),
      Fee: "12",
      Flags: 0,
      Sequence: 6,
      SigningPubKey: `ED${"33".repeat(32)}`,
      TxnSignature: "44".repeat(64),
      ...over,
    } as never),
    { ledgerIndex: 960, ...at },
  );

interface Asked {
  readonly issued?: number;
  /** A search position as the read writes it, before `positionFor` binds it to the reference read. */
  readonly search?: Omit<XrplCursor, "check">;
  readonly payee?: string;
}

/** The read of the channel, whose create is at ledger 990, under an option that states `stated` as its agreement. */
async function read(stated: XrplLanded | number, over: Partial<XrplReader> = {}, asked: Asked = {}): Promise<XrplStatus> {
  const option = following(asked.issued === undefined ? U.fixed.O : stating(U.fixed.O, asked.issued), typeof stated === "number" ? stated : { transaction: stated.hash });
  const ref = await uptoXrpl.reference({ ...U.fixed.P, accepted: option } as never, option, { act: "payment", h: U.fixed.H });
  if (isRefusal(ref)) throw new Error(ref.code);
  const held = [create, ...(typeof stated === "number" ? [] : [stated])];
  const reader = xrplReader({
    tx: async (h) => held.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
    channel: async () => ({ account: PAYER, destination: PAYEE, amount: "10000000", previousTxn: create.hash, previousLedger: 990 }),
    ...over,
  });
  const read = { ...ref, payee: asked.payee ?? ref.payee };
  return uptoXrpl.status(read, reader, { act: "payment", finality: "validated", ...(asked.search === undefined ? {} : { search: positionFor(read, asked.search) }) });
}

describe("x402/upto/xrpl: an agreement stated as its own transaction", () => {
  const unshown = { state: "pending", reason: "agreement-unshown", transaction: create.hash, rangeLeft: false };

  it("the payer's own Payment whose InvoiceID is H's, in an earlier ledger: settled", async () => {
    expect(await read(agreement({}))).toMatchObject({ state: "settled", transaction: create.hash });
  });

  it.each([
    ["sent by a Delegate of the payer's, whose key signed it", agreement({ Delegate: PAYEE })],
    ["in a ledger above the latest validated one server_info states", agreement({}, { ledgerIndex: 1001 })],
    ["with a failed result", agreement({}, { result: "tecPATH_DRY" })],
  ])("%s: agreement-unshown", async (_case, tx) => {
    expect(await read(tx)).toMatchObject(unshown);
  });

  it("the payer being the option's payee, whose own act is no agreement: agreement-unshown", async () => {
    expect(await read(agreement({}), {}, { payee: PAYER })).toMatchObject(unshown);
  });

  it("history the server lacks: history-gap, and agreement-unshown where it holds it all", async () => {
    const gone = agreement({});
    const tx: XrplReader["tx"] = async (h) => (h === create.hash ? create : { notFound: true, searchedAll: false });
    const from = (first: number): Partial<XrplReader> => ({ tx, server: async () => ({ validated: 1000, completeLedgers: `${first}-1000` }) });
    expect(await read(gone, from(950), { issued: 900 })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(await read(gone, from(900), { issued: 900 })).toMatchObject(unshown);
    // The ledger an agreement settled by, at or below the validated one.
    expect(await read(960, { ledger: async () => ({ notFound: true }) })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});

describe("x402/upto/xrpl: a search position that names a step of the channel's thread", () => {
  // The position's ledger, 900, is before the agreement's, 950; nothing this call read names the step there.
  it("answers no before-position from the position alone: the step is read first, and one the server does not find is history-gap", async () => {
    const search = { ledger: 900, previous: "AB".repeat(32) };
    expect(await read(950, {}, { search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
