// An x402/exact/xrpl payment read through a server whose `account_tx` covers the range asked and leaves out one of the
// payer's own transactions, as an index with a hole answers it, or whose `server_info` and `account_info` are answered
// at different ledgers, as behind a balancer. A listing answered short says nothing of what it left out, so absence is
// proven only where the payer's account itself shows that the listing holds every transaction of the payer's: its
// `Sequence` and `TicketCount` at the ledger before the search's start and at the ledger the instrument was read at,
// state a server that does not hold the ledger refuses, moved by exactly what the transactions the listing holds take
// (read-status rule 25; the profile x402-exact-xrpl, rule 15). Each ledger here is constructed: the server answers
// `account_info` at any ledger from the transactions it holds, as rippled applies them (its `Transactor`,
// `consumeSeqProxy`: a transaction signed with a `Sequence` advances the account's `Sequence` by one, one signed with a
// `TicketSequence` deletes that ticket; `CreateTicket`: a successful TicketCreate takes `TicketCount` more sequence
// numbers and adds as many tickets). Each case states the answer the rules give; each control, a server whose listing
// is whole, that the test could fail.
import { readFileSync } from "node:fs";
import { decode, encode } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import type { XrplCursor, XrplLanded, XrplReader, XrplStatus } from "../src/xrpl.js";
import { ISSUE_HASH, stating, unchecked } from "./fixtures/xrpl-position.js";
import { landed } from "./fixtures/xrpl-reader.js";
import { resigned } from "./fixtures/xrpl-resign.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const PAYER = V.V2.expectReference.signed.account as string;
const rows = V.read.rows as { case: string; presented: string; landed?: string }[];
/** V2: the payer's Sequence 7, its LastLedgerSequence 1000. */
const V2 = rows.find((r) => r.case.startsWith("a lapse"))!.presented;
/** V2's fields with Sequence 0 and TicketSequence 9: it carries the same InvoiceID. */
const TICKET = rows[0]!.landed!;
const FROM = 900;

/** One of the payer's own transactions that carries no H: an AccountSet, at its sequence number or ticket. */
function own(instrument: { Sequence: number } | { TicketSequence: number }, extra: Record<string, unknown> = {}): string {
  return encode({
    TransactionType: "AccountSet",
    Account: PAYER,
    Fee: "12",
    Flags: 0,
    ...("Sequence" in instrument ? instrument : { Sequence: 0, ...instrument }),
    SigningPubKey: `ED${"11".repeat(32)}`,
    TxnSignature: "22".repeat(64),
    ...extra,
  } as never);
}
/** A TicketCreate of the payer's, at its sequence number or ticket, creating `count` tickets. */
const ticketCreate = (instrument: { Sequence: number } | { TicketSequence: number }, count: number): string =>
  own(instrument, { TransactionType: "TicketCreate", TicketCount: count });

/** What a transaction of the payer's takes from its account, as rippled applies it: its Sequence and TicketCount moved. */
function takes(l: XrplLanded): { sequence: number; tickets: number } {
  const tx = decode(l.blob) as { Account: string; Sequence: number; TransactionType: string; TicketCount?: number };
  if (tx.Account !== PAYER || !l.validated) return { sequence: 0, tickets: 0 };
  const byTicket = tx.Sequence === 0;
  const created = tx.TransactionType === "TicketCreate" && l.result === "tesSUCCESS" ? tx.TicketCount! : 0;
  return byTicket ? { sequence: created, tickets: created - 1 } : { sequence: 1 + created, tickets: created };
}

interface Ledger {
  /** Every transaction of the payer's account the ledger holds. */
  txs: readonly XrplLanded[];
  /** Those the listing leaves out. */
  omit?: readonly string[];
  /** The payer's Sequence and TicketCount at the end of the ledger before the search's start. */
  start: { sequence: number; tickets: number };
  /** The validated ledger `server_info` states, and the one `account_info` and `ledger_entry` read at. */
  serverValidated: number;
  valueLedger: number;
  /** The last ledger the node that answers `account_tx` holds. */
  listedTo?: number;
  /** The ledger the payer's account was created in, where it is in the search's range: no account before it. */
  createdAt?: number;
}

/** The server, and every `account_tx` range and `account_info` ledger it was asked. */
function serverOf(l: Ledger): { reader: XrplReader; asked: { accountTx: [number, number][]; accountInfo: (string | number)[] } } {
  const asked = { accountTx: [] as [number, number][], accountInfo: [] as (string | number)[] };
  const at = (ledger: "validated" | "current" | number): number =>
    ledger === "validated" ? l.valueLedger : ledger === "current" ? l.valueLedger + 1 : ledger;
  const stateAt = (ledger: number) =>
    l.txs
      .filter((t) => t.ledgerIndex! <= ledger)
      .map(takes)
      .reduce((s, d) => ({ sequence: s.sequence + d.sequence, tickets: s.tickets + d.tickets }), l.start);
  const reader: XrplReader = {
    network: "xrpl:1",
    server: async () => ({ validated: l.serverValidated, completeLedgers: `1-${l.serverValidated}` }),
    ledger: async (index) => ({ ledgerIndex: index, hash: ISSUE_HASH }),
    tx: async (h) => l.txs.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true },
    accountTx: async (account, range) => {
      asked.accountTx.push([range.min, range.max]);
      const max = Math.min(range.max, l.listedTo ?? range.max);
      const listed = account !== PAYER ? [] : l.txs.filter((t) => !(l.omit ?? []).includes(t.hash) && t.ledgerIndex! >= range.min && t.ledgerIndex! <= max);
      return { transactions: listed, min: range.min, max };
    },
    accountInfo: async (account, ledger) => {
      asked.accountInfo.push(ledger);
      const index = at(ledger);
      if (account !== PAYER || (l.createdAt !== undefined && index < l.createdAt)) return { notFound: true, ledgerIndex: index };
      const s = stateAt(index);
      return { sequence: s.sequence, tickets: s.tickets, ledgerIndex: index };
    },
    ticket: async (account, ticket, ledger) => {
      const index = at(ledger);
      const used = l.txs.some((t) => t.ledgerIndex! <= index && (decode(t.blob) as { TicketSequence?: number }).TicketSequence === ticket);
      return { present: account === PAYER && !used, ledgerIndex: index };
    },
    channel: async () => ({ notFound: true, ledgerIndex: l.valueLedger }),
  };
  return { reader, asked };
}

async function read(l: Ledger, search?: XrplCursor): Promise<{ answer: XrplStatus; asked: ReturnType<typeof serverOf>["asked"] }> {
  const option = stating(V.V2.accepted, FROM);
  const payment = { x402Version: 2, accepted: option, payload: { signedTxBlob: V2 } };
  const ref = await exactXrpl.reference(payment as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  const { reader, asked } = serverOf(l);
  const answer = await exactXrpl.status(ref, reader, { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
  return { answer, asked };
}

/** The answer of a listing the payer's account shows short: its position is the search's start. */
const unproven = { state: "pending", reason: "absence-unproven", search: { ledger: FROM, counted: { sequence: 0, tickets: 0 } }, rangeLeft: false, foreign: [] };

describe("V2 never lands; the payer's retry carrying H under its ticket 9 lands at ledger 995", () => {
  const retry = landed(TICKET, { ledgerIndex: 995, delivered: "1000000" });
  const base: Ledger = { txs: [retry], start: { sequence: 7, tickets: 1 }, serverValidated: 1010, valueLedger: 1010 };

  it("control, a whole listing: settled on the retry", async () => {
    const { answer, asked } = await read(base);
    expect(answer).toMatchObject({ state: "settled", transaction: retry.hash, presented: "no" });
    expect(asked.accountTx).toStrictEqual([[FROM, 1010]]);
  });

  it("a listing that leaves the retry out: absence-unproven, the ticket the listing does not account for showing it short", async () => {
    // The payer's Sequence is 7 at both ledgers, so a count of sequence numbers alone holds: its TicketCount, 1 before
    // the search and 0 at the lapse, shows a ticket taken by a transaction the listing does not hold.
    const { answer, asked } = await read({ ...base, omit: [retry.hash] });
    expect(unchecked(answer)).toStrictEqual(unproven);
    expect(asked.accountTx).toStrictEqual([[FROM, 1010]]);
    expect(asked.accountInfo).toContain(FROM - 1);
  });

  it("server_info answered by a member at 994, account_info by one at 1010: the search reads to 1010, the ledger the lapse was read at", async () => {
    const { answer, asked } = await read({ ...base, serverValidated: 994 });
    expect(answer).toMatchObject({ state: "settled", transaction: retry.hash });
    expect(asked.accountTx).toStrictEqual([[FROM, 1010]]);
  });

  it("the same, the node that answers account_tx holding ledgers to 994: never failed, the search not read to 1010", async () => {
    const { answer, asked } = await read({ ...base, serverValidated: 994, listedTo: 994 });
    expect(answer).toMatchObject({ state: "pending", reason: "search-incomplete", search: { ledger: 995 } });
    expect(asked.accountTx).toStrictEqual([[FROM, 1010]]);
  });

  it("the next call, from the position the first answered, through the same node still at 994: unreadable, history-gap", async () => {
    // The node shows it does not hold the ledgers asked, answering the range to its own validated ledger (read-status
    // rule 19): the call that begins there ends there, never `pending` held at the position it began from.
    const l: Ledger = { ...base, serverValidated: 994, listedTo: 994 };
    const first = (await read(l)).answer;
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { ledger: 995 } });
    const { answer, asked } = await read(l, (first as { search: XrplCursor }).search);
    expect(answer).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(asked.accountTx).toStrictEqual([[995, 1010]]);
  });

  it("one honest server: the retry validates at 1001, between server_info (1000) and account_info (1001): settled", async () => {
    const late = landed(TICKET, { ledgerIndex: 1001, delivered: "1000000" });
    const { answer, asked } = await read({ ...base, txs: [late], serverValidated: 1000, valueLedger: 1001 });
    expect(answer).toMatchObject({ state: "settled", transaction: late.hash });
    expect(asked.accountTx).toStrictEqual([[FROM, 1001]]);
  });
});

describe("V2 lands tecPATH_DRY at 990, taking Sequence 7; the payer's retry carrying H at Sequence 8 lands at 995", () => {
  const failedV2 = landed(V2, { ledgerIndex: 990, result: "tecPATH_DRY" });
  const retry = landed(resigned(V2.replace("2400000007", "2400000008")), { ledgerIndex: 995, delivered: "1000000" });
  const base: Ledger = { txs: [failedV2, retry], start: { sequence: 7, tickets: 0 }, serverValidated: 1010, valueLedger: 1010 };

  it("control, a whole listing: settled on the retry", async () => {
    expect((await read(base)).answer).toMatchObject({ state: "settled", transaction: retry.hash });
  });

  it("a listing that holds the tec and leaves the retry out: absence-unproven, never transaction-failed", async () => {
    // Sequence 9 at the lapse, 7 before the search, against the one sequence number the listing's tec took.
    const { answer, asked } = await read({ ...base, omit: [retry.hash] });
    expect(answer).toMatchObject(unproven);
    expect(asked.accountInfo).toContain(FROM - 1);
  });

  it("the tec alone, the listing whole: transaction-failed, the count proving it", async () => {
    const { answer, asked } = await read({ ...base, txs: [failedV2] });
    expect(answer).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: failedV2.hash });
    expect(asked.accountInfo).toContain(FROM - 1);
  });
});

describe("Sequence 7 taken by the payer's Payment without H at 990; the payer's retry carrying H at Sequence 8 lands at 995", () => {
  const other = landed(resigned(V2.replace("5011FD9A", "5011FE9A")), { ledgerIndex: 990, delivered: "1000000" });
  const retry = landed(resigned(V2.replace("2400000007", "2400000008")), { ledgerIndex: 995, delivered: "1000000" });
  const base: Ledger = { txs: [other, retry], start: { sequence: 7, tickets: 0 }, serverValidated: 1010, valueLedger: 1010 };

  it("control, a whole listing: settled on the retry", async () => {
    expect((await read(base)).answer).toMatchObject({ state: "settled", transaction: retry.hash });
  });

  it("a listing that holds the consumer and leaves the retry out: absence-unproven, never instrument-consumed", async () => {
    expect((await read({ ...base, omit: [retry.hash] })).answer).toMatchObject(unproven);
  });

  it("the consumer alone, the listing whole: instrument-consumed, the count proving it", async () => {
    expect((await read({ ...base, txs: [other] })).answer).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: other.hash });
  });
});

describe("tickets: V2's Sequence 7 taken by the payer's TicketCreate, which makes tickets 8 to 10", () => {
  // The TicketCreate signed at Sequence 7 takes it and three more, moving the account's Sequence from 7 to 11 and its
  // TicketCount by 3; ticket 9 then signs an AccountSet (TicketCount less one), and ticket 8 a TicketCreate of two
  // tickets (Sequence 11 to 13, TicketCount less one and plus two).
  const created = landed(ticketCreate({ Sequence: 7 }, 3), { ledgerIndex: 950 });
  const used = landed(own({ TicketSequence: 9 }), { ledgerIndex: 960 });
  const more = landed(ticketCreate({ TicketSequence: 8 }, 2), { ledgerIndex: 970 });
  const base: Ledger = { txs: [created, used, more], start: { sequence: 7, tickets: 0 }, serverValidated: 1010, valueLedger: 1010 };

  it("a whole listing: instrument-consumed, naming the TicketCreate, the count proving the listing whole", async () => {
    const { answer, asked } = await read(base);
    expect(answer).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: created.hash });
    expect(asked.accountInfo).toContain(FROM - 1);
  });

  it("a listing that leaves out the transaction ticket 9 signed: absence-unproven", async () => {
    expect((await read({ ...base, omit: [used.hash] })).answer).toMatchObject(unproven);
  });

  it("a listing that leaves out the TicketCreate ticket 8 signed: absence-unproven", async () => {
    expect((await read({ ...base, omit: [more.hash] })).answer).toMatchObject(unproven);
  });
});

describe("V2 never lands, and no transaction of the payer's carries H", () => {
  it("no transaction of the payer's in the range, the listing whole: instrument-unused, proven by the account", async () => {
    const { answer, asked } = await read({ txs: [], start: { sequence: 7, tickets: 0 }, serverValidated: 1010, valueLedger: 1010 });
    expect(answer).toStrictEqual({ state: "failed", reason: "instrument-unused", finality: "validated", through: 1010, foreign: [] });
    expect(asked.accountInfo).toContain(FROM - 1);
  });

  it("a ticket of the payer's used by a transaction the listing leaves out: absence-unproven", async () => {
    const hidden = landed(own({ TicketSequence: 24 }), { ledgerIndex: 970 });
    const l: Ledger = { txs: [hidden], omit: [hidden.hash], start: { sequence: 7, tickets: 1 }, serverValidated: 1010, valueLedger: 1010 };
    expect(unchecked((await read(l)).answer)).toStrictEqual(unproven);
  });

  it("an account the ledger before the search does not show: absence-unproven, the count having no start", async () => {
    const { answer } = await read({ txs: [], start: { sequence: 7, tickets: 0 }, serverValidated: 1010, valueLedger: 1010, createdAt: FROM });
    expect(unchecked(answer)).toStrictEqual(unproven);
  });
});
