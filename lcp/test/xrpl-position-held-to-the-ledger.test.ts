// The position at issue held to the XRP Ledger by its hash, the search's fixed end, and the position of a search read
// whole. A read answered `failed`, or `not-found`, from a position it never checked against the ledger, so one whose hash
// no ledger of the server's has decided a sale (read-status rule 4); its search followed the head at every call, so
// that a payer whose account kept on taking sequence numbers outran it (x402-exact-xrpl.md, rule 13); and a listing read whole gave no
// position, so that a caller started again from the issue ledger each time (rule 19). The issue ledger is Testnet's
// 387000, its hash and the hash of the ledger before it as rippled answered them (fixtures/xrpl-ledger-testnet.json);
// everything above it is constructed: V2 of x402-exact-xrpl.json, presented under its option stating that ledger.
import { readFileSync } from "node:fs";
import { encode } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { isRefusal } from "../src/index.js";
import { xrplCloseStatus } from "../src/internal/xrpl-session.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import { xrplChargeStatus, type XrplCursor, type XrplLanded, type XrplReader, type XrplRef, type XrplStatus } from "../src/xrpl.js";
import { issuedAt, positionFor, stating, unchecked } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";
import { resigned } from "./fixtures/xrpl-resign.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const R = JSON.parse(readFileSync(new URL("./fixtures/xrpl-ledger-testnet.json", import.meta.url), "utf8"));
const RECORDED = R.calls[0].answer.result as { ledger_index: number; ledger_hash: string; ledger: { parent_hash: string } };
const ISSUED = RECORDED.ledger_index;
const HASH = RECORDED.ledger_hash;
/** The hash of the ledger before the issue ledger: another ledger's hash, real on the same network. */
const ANOTHER = RECORDED.ledger.parent_hash;
const PAYER = V.V2.expectReference.signed.account as string;
const query = { act: "payment", finality: "validated" } as const;

/** V2's reference under its option stating the issue ledger with `hash`. */
async function reference(hash = HASH): Promise<XrplRef> {
  const option = stating(V.V2.accepted, { number: String(ISSUED), hash });
  const ref = await exactXrpl.reference({ x402Version: 2, accepted: option, payload: { signedTxBlob: V.V2.blob } } as never, option);
  if (isRefusal(ref)) throw new Error(ref.code);
  return ref;
}

interface Server {
  readonly validated: number;
  /** The payer's transactions, each taking one sequence number, V2's 7 the first unless `sequence` says otherwise. */
  readonly txs?: readonly XrplLanded[];
  /** The payer's `Sequence` before the issue ledger. */
  readonly sequence?: number;
  /** The most transactions a page holds, and the pages one read is served. */
  readonly page?: number;
  readonly pages?: number;
  /** The ledgers `account_info` answers; every one by default. */
  readonly ledger?: XrplReader["ledger"];
}

/** A Testnet server at `validated`, its payer's account moved by each of `txs`, and every `account_tx` range asked. */
function serverOf(s: Server, asked: string[] = []): XrplReader {
  const txs = s.txs ?? [];
  let pages = 0;
  return xrplReader({
    server: async () => ({ validated: s.validated, completeLedgers: `1-${s.validated}` }),
    ledger: s.ledger ?? (async (index) => {
      asked.push(`ledger ${index}`);
      return index === ISSUED ? { ledgerIndex: ISSUED, hash: HASH } : { notFound: true };
    }),
    tx: async (h) => txs.find((t) => t.hash === h && t.ledgerIndex! <= s.validated) ?? { notFound: true, searchedAll: true },
    accountInfo: async (account, ledger) => {
      const at = ledger === "validated" ? s.validated : ledger === "current" ? s.validated + 1 : ledger;
      if (account !== PAYER) return { notFound: true, ledgerIndex: at };
      return { sequence: (s.sequence ?? 7) + txs.filter((t) => t.ledgerIndex! <= at).length, tickets: 0, ledgerIndex: at };
    },
    accountTx: async (_a, range, marker) => {
      asked.push(`account_tx ${range.min}-${range.max}`);
      if (++pages > (s.pages ?? Infinity)) throw new ReaderError("transport", "rate limited");
      const from = marker?.ledger ?? range.min;
      const rest = txs.filter((t) => t.ledgerIndex! >= from && t.ledgerIndex! <= range.max);
      const transactions = rest.slice(0, s.page ?? 100);
      const next = rest[transactions.length];
      return { transactions, min: range.min, max: range.max, ...(next === undefined ? {} : { marker: { ledger: next.ledgerIndex!, seq: 0 } }) };
    },
  });
}

/** A transaction of the payer's own that carries no H and takes `Sequence`, at `ledger`. */
const own = (Sequence: number, ledger: number): XrplLanded =>
  landed(encode({ TransactionType: "AccountSet", Account: PAYER, Sequence, Fee: "12", Flags: 0, SigningPubKey: `ED${"11".repeat(32)}`, TxnSignature: "22".repeat(64) }), {
    ledgerIndex: ledger,
  });

/** V2 never landed, its `LastLedgerSequence`, 1000, long past. */
const unpaid: Server = { validated: ISSUED + 100 };
const lapsed = { state: "failed", reason: "instrument-unused", finality: "validated", through: ISSUED + 100, foreign: [] };
const mismatch = { state: "unreadable", reason: "position-mismatch", foreign: [] };

describe("x402/exact/xrpl: the position at issue held to the ledger by its hash", () => {
  it("the ledger's own hash: a lapse the payer's account proves is failed", async () => {
    const asked: string[] = [];
    expect(await exactXrpl.status(await reference(), serverOf(unpaid, asked), query)).toStrictEqual(lapsed);
    expect(asked).toStrictEqual([`account_tx ${ISSUED}-${ISSUED + 100}`, `ledger ${ISSUED}`]);
  });

  it("another hash: position-mismatch, never failed", async () => {
    expect(await exactXrpl.status(await reference(ANOTHER), serverOf(unpaid), query)).toStrictEqual(mismatch);
  });

  it("another hash, while the payment presented can still land: position-mismatch, never pending", async () => {
    const ref = await reference(ANOTHER);
    const live = { ...ref, signed: { ...ref.signed!, lastLedgerSequence: null } };
    expect(await exactXrpl.status(live, serverOf(unpaid), query)).toStrictEqual(mismatch);
    expect(await exactXrpl.status({ ...live, position: { number: ISSUED, hash: HASH } }, serverOf(unpaid), query)).toMatchObject({
      state: "pending",
      reason: "instrument-live",
    });
  });

  it("another hash, the payment landed: settled, with no ledger asked", async () => {
    const asked: string[] = [];
    const paid = landed(V.V2.blob, { ledgerIndex: ISSUED + 5, delivered: "1000000" });
    expect(await exactXrpl.status(await reference(ANOTHER), serverOf({ ...unpaid, txs: [paid] }, asked), query)).toMatchObject({
      state: "settled",
      transaction: paid.hash,
    });
    expect(asked).not.toContain(`ledger ${ISSUED}`);
  });

  it.each([
    ["a ledger the server does not hold", async () => ({ notFound: true }) as const],
    ["a call that fails", async () => Promise.reject(new ReaderError("transport"))],
    ["an answer for another ledger", async () => ({ ledgerIndex: ISSUED + 1, hash: HASH })],
  ] as const)("%s: the position proves nothing, absence-unproven", async (_case, ledger) => {
    expect(await exactXrpl.status(await reference(), serverOf({ ...unpaid, ledger }), query)).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
    });
  });
});

describe("mpp/charge/xrpl: a payment presented by its hash alone, not found", () => {
  const ref = (hash: string): XrplRef => ({
    network: "xrpl:1",
    transaction: "AB".repeat(32),
    h: "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    payee: V.V2.accepted.payTo,
    position: { number: ISSUED, hash },
  });

  it("is not-found from a position the ledger has, and position-mismatch from one it has under another hash", async () => {
    expect(await xrplChargeStatus(ref(HASH), serverOf(unpaid), query)).toMatchObject({ state: "pending", reason: "not-found" });
    expect(await xrplChargeStatus(ref(ANOTHER), serverOf(unpaid), query)).toStrictEqual(mismatch);
  });

  it("is never not-found from a position the read could not hold to the ledger", async () => {
    const at = (ledger: XrplReader["ledger"]) => xrplChargeStatus(ref(HASH), serverOf({ ...unpaid, ledger }), query);
    expect(await at(async () => ({ notFound: true }))).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(await at(async () => Promise.reject(new ReaderError("transport")))).toStrictEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("asks on from the ledger after the last it asked", async () => {
    const ranges: unknown[] = [];
    const reader = (validated: number): XrplReader => ({
      ...serverOf({ validated }),
      tx: async (_h, range) => {
        ranges.push(range);
        return { notFound: true, searchedAll: range !== null };
      },
    });
    const first = await xrplChargeStatus(ref(HASH), reader(ISSUED + 100), query);
    expect(first).toMatchObject({ state: "pending", reason: "not-found", search: { ledger: ISSUED + 101, lookup: true }, rangeLeft: false });
    const search = (first as { search: XrplCursor }).search;
    expect(await xrplChargeStatus(ref(HASH), reader(ISSUED + 100), { ...query, search })).toStrictEqual(first);
    await xrplChargeStatus(ref(HASH), reader(ISSUED + 120), { ...query, search });
    expect(ranges).toStrictEqual([{ min: ISSUED, max: ISSUED + 100 }, null, { min: ISSUED + 101, max: ISSUED + 120 }]);
  });

  // Where a server once answered, wrongly, that it had searched every ledger and held no such payment, the position
  // passed the payment's ledger, and every later answer of it was thrown away as one out of the range asked: a payment
  // the server returned read `not-found` for ever. A payment returned is the act, wherever it lies (read-status rule 16).
  it.each([
    ["below the place the lookup resumes from", ISSUED + 99, ISSUED + 100],
    ["below it, the ledger having moved on", ISSUED + 99, ISSUED + 5000],
    ["below the issue ledger", ISSUED - 10, ISSUED + 100],
  ])("a payment the server answers validated %s is the act: settled", async (_case, ledgerIndex, validated) => {
    const C = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-xrpl.json", import.meta.url), "utf8"));
    const paid = landed(C.V3.blob, { ledgerIndex, delivered: "1000000" });
    const named: XrplRef = { ...ref(HASH), ...C.V3.expectReference, signed: undefined, transaction: paid.hash, position: { number: ISSUED, hash: HASH } };
    const reader: XrplReader = { ...serverOf({ validated }), tx: async () => paid };
    const search = positionFor(named, { ledger: ISSUED + 101, lookup: true });
    for (const q of [query, { ...query, search }]) {
      expect(await xrplChargeStatus(named, reader, q)).toMatchObject({ state: "settled", transaction: paid.hash, position: ledgerIndex });
    }
  });
});

// A reported close was placed against the position at issue, so one a server served from a position it held under another
// hash, or above it, answered by that position. A close found is the act the reference names, and stands wherever it lies.
describe("mpp/session/xrpl: a reported close, whatever the position at issue", () => {
  const CHANNEL = "CD".repeat(32);
  const reading = async (hash: string, ledgerIndex: number): Promise<{ answer: XrplStatus; asked: string[] }> => {
    const closing = landed(V.V2.blob, { ledgerIndex, deletedChannels: [CHANNEL] });
    const ref = { phase: "close" as const, network: "xrpl:1" as const, channel: CHANNEL, transaction: closing.hash, payee: "x", position: { number: ISSUED, hash } };
    const asked: string[] = [];
    const reader: XrplReader = {
      ...serverOf(unpaid, asked),
      server: async () => (asked.push("server_info"), { validated: ISSUED + 100, completeLedgers: "empty" }),
      tx: async () => (asked.push("tx"), closing),
    };
    return { answer: await xrplCloseStatus(ref, reader, query), asked };
  };

  it.each([
    ["after it", HASH, ISSUED + 1],
    ["before it", HASH, ISSUED - 1],
    ["after one the ledger has under another hash", ANOTHER, ISSUED + 1],
    ["before one the ledger has under another hash", ANOTHER, ISSUED - 1],
  ])("%s: settled, with one call", async (_case, hash, ledgerIndex) => {
    const { answer, asked } = await reading(hash, ledgerIndex);
    expect(answer).toMatchObject({ state: "settled", position: ledgerIndex });
    expect(asked).toStrictEqual(["tx"]);
  });
});

describe("x402/exact/xrpl: the search's fixed end", () => {
  /** A payer whose account takes a sequence number each ledger, the first V2's 7, taken by a payment that carries no H. */
  const busy = (to: number): XrplLanded[] => Array.from({ length: to - ISSUED }, (_, i) => own(7 + i, ISSUED + 1 + i));
  const read = async (search: XrplCursor | undefined, s: Server, asked: string[] = []): Promise<XrplStatus> =>
    exactXrpl.status(await reference(), serverOf(s, asked), { ...query, ...(search === undefined ? {} : { search }) });

  it("is the ledger of the call that first read the instrument taken: a search the head outruns ends there, failed through it", async () => {
    // Each call is served one page of ten of the payer's transactions, while its account takes ten more.
    const answers: XrplStatus[] = [];
    let search: XrplCursor | undefined;
    for (let call = 0; call < 8; call++) {
      const validated = ISSUED + 40 + 10 * call;
      const a = await read(search, { validated, txs: busy(validated), page: 10, pages: call < 3 ? 1 : Infinity });
      answers.push(a);
      if (a.state !== "pending") break;
      search = a.search;
    }
    expect(answers.slice(0, 3)).toMatchObject([10, 20, 30].map((n) => ({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { ledger: ISSUED + n + 1, end: ISSUED + 40 } })));
    expect(answers[3]).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: own(7, 0).hash, through: ISSUED + 40 });
    expect(answers).toHaveLength(4);
  });

  it("is read to by every later call, and by no server behind it", async () => {
    const asked: string[] = [];
    const search = positionFor(await reference(), { ledger: ISSUED + 31, seq: 0, found: own(7, 0).hash, counted: { sequence: 30, tickets: 0 }, end: ISSUED + 40 });
    expect(await read(search, { validated: ISSUED + 90, txs: busy(ISSUED + 90) }, asked)).toMatchObject({ state: "failed", through: ISSUED + 40 });
    expect(asked).toContain(`account_tx ${ISSUED + 31}-${ISSUED + 40}`);
    expect(await read(search, { validated: ISSUED + 39, txs: busy(ISSUED + 39) })).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("is not fixed while the payment presented can still land", async () => {
    // Sequence 7 not yet taken: the payer's transactions sign tickets, which this server's account does not count.
    const ref = await reference();
    const live = { ...ref, signed: { ...ref.signed!, lastLedgerSequence: null } };
    const reader = serverOf({ validated: ISSUED + 40 });
    const paged: XrplReader = { ...reader, accountTx: async (_a, range) => ({ transactions: [], min: range.min, max: range.max, marker: { ledger: range.min + 5, seq: 0 } }) };
    const a = await exactXrpl.status(live, { ...paged, accountTx: async (acc, range, marker) => (marker === undefined ? paged.accountTx(acc, range) : Promise.reject(new ReaderError("transport"))) }, query);
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live", search: { ledger: ISSUED + 5, seq: 0 } });
    expect((a as { search: XrplCursor }).search).not.toHaveProperty("end");
  });

  it("is not fixed by a lapse seen at the current ledger alone, which no validated ledger shows", async () => {
    // Validated at the signed LastLedgerSequence, where the payment can still be, the current ledger past it.
    const ref = await reference();
    const signed = { ...ref.signed!, lastLedgerSequence: ISSUED + 40 };
    const paged: XrplReader = {
      ...serverOf({ validated: ISSUED + 40 }),
      accountTx: async (_a, range, marker) =>
        marker === undefined ? { transactions: [], min: range.min, max: range.max, marker: { ledger: ISSUED + 5, seq: 0 } } : Promise.reject(new ReaderError("transport")),
    };
    const a = await exactXrpl.status({ ...ref, signed }, paged, query);
    expect(a).toMatchObject({ state: "pending", rangeLeft: true, search: { ledger: ISSUED + 5, seq: 0 } });
    expect((a as { search: XrplCursor }).search).not.toHaveProperty("end");
  });

  it("is read past where the payment could still land there: at or below the signed LastLedgerSequence, its sequence number not taken", async () => {
    const ref = await reference();
    const lapsing = { ...ref, signed: { ...ref.signed!, lastLedgerSequence: ISSUED + 50 } };
    const from = { ledger: ISSUED, counted: { sequence: 0, tickets: 0 } };
    expect(await exactXrpl.status(lapsing, serverOf(unpaid), { ...query, search: positionFor(ref, { ...from, end: ISSUED + 50 }) })).toMatchObject({ state: "failed", through: ISSUED + 100 });
    expect(await exactXrpl.status(lapsing, serverOf(unpaid), { ...query, search: positionFor(ref, { ...from, end: ISSUED + 51 }) })).toMatchObject({ state: "failed", through: ISSUED + 51 });
  });

  it("is read past where the transaction that took the sequence number lies after it", async () => {
    const ref = await reference();
    const took = own(7, ISSUED + 60);
    const search = positionFor(ref, { ledger: ISSUED + 1, found: took.hash, counted: { sequence: 0, tickets: 0 }, end: ISSUED + 50 });
    expect(await exactXrpl.status(ref, serverOf({ ...unpaid, txs: [took] }), { ...query, search })).toMatchObject({ state: "failed", transaction: took.hash, through: ISSUED + 100 });
  });

  it("is unparseable below the place the search resumes from", async () => {
    expect(await read(positionFor(await reference(), { ledger: ISSUED + 41, end: ISSUED + 40 }), unpaid)).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("x402/exact/xrpl: the position of a search read whole", () => {
  /** The search's start: the issue ledger, nothing counted. */
  const start = { ledger: ISSUED, counted: { sequence: 0, tickets: 0 } };

  it("is the ledger after the last it read, from which the next call reads on to an act that landed since", async () => {
    const ref = await reference();
    const live = { ...ref, signed: { ...ref.signed!, lastLedgerSequence: null } };
    const first = await exactXrpl.status(live, serverOf(unpaid), query);
    expect(first).toMatchObject({ state: "pending", reason: "instrument-live", rangeLeft: false, search: { ledger: ISSUED + 101, counted: { sequence: 0, tickets: 0 } } });
    const asked: string[] = [];
    const copy = landed(V.read.rows.find((r: { case: string }) => r.case.startsWith("a re-signed copy")).landed, { ledgerIndex: ISSUED + 105, delivered: "1000000" });
    const next = await exactXrpl.status(live, serverOf({ validated: ISSUED + 110, txs: [copy] }, asked), { ...query, search: (first as { search: XrplCursor }).search });
    expect(next).toMatchObject({ state: "settled", transaction: copy.hash });
    expect(asked).toStrictEqual([`account_tx ${ISSUED + 101}-${ISSUED + 110}`]);
  });

  it("is its start where the payer's account shows the listing left a transaction out, so the next call lists from the start", async () => {
    // Sequence 7 is taken, by a transaction the listing does not show.
    const reader: XrplReader = { ...serverOf({ ...unpaid, txs: [own(7, ISSUED + 3)] }), accountTx: async (_a, range) => ({ transactions: [], min: range.min, max: range.max }) };
    const answer = await exactXrpl.status(await reference(), reader, query);
    expect(unchecked(answer)).toStrictEqual({ state: "pending", reason: "search-incomplete", search: start, rangeLeft: false, foreign: [] });
  });

  it("is its start where the account cannot be read at the ledger before the issue ledger: an act the listing left out settles the next call", async () => {
    const copy = landed(V.read.rows.find((r: { case: string }) => r.case.startsWith("a re-signed copy")).landed, { ledgerIndex: ISSUED + 60, delivered: "1000000" });
    const unread = (r: XrplReader): XrplReader => ({ ...r, accountInfo: async (a, l) => (l === ISSUED - 1 ? Promise.reject(new ReaderError("history")) : r.accountInfo(a, l)) });
    const hidden: XrplReader = { ...serverOf(unpaid), accountTx: async (_a, range) => ({ transactions: [], min: range.min, max: range.max }) };
    const first = await exactXrpl.status(await reference(), unread(hidden), query);
    expect(unchecked(first)).toStrictEqual({ state: "pending", reason: "absence-unproven", search: start, rangeLeft: false, foreign: [] });
    expect(await exactXrpl.status(await reference(), unread(serverOf({ ...unpaid, txs: [copy] })), { ...query, search: (first as { search: XrplCursor }).search })).toMatchObject({ state: "settled", transaction: copy.hash });
  });

  it("is given where the sequence number was taken before the issue ledger, the account's counts showing nothing left out", async () => {
    // The buyer signed a sequence number already taken: no page from the issue ledger on can hold what took it.
    const asked: string[] = [];
    const stale = (validated: number): XrplReader => serverOf({ validated, sequence: 8 }, asked);
    const first = await exactXrpl.status(await reference(), stale(ISSUED + 100), query);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { ledger: ISSUED + 101 } });
    await exactXrpl.status(await reference(), stale(ISSUED + 200), { ...query, search: (first as { search: XrplCursor }).search });
    expect(asked.filter((a) => a.startsWith("account_tx"))).toStrictEqual([`account_tx ${ISSUED}-${ISSUED + 100}`, `account_tx ${ISSUED + 101}-${ISSUED + 200}`]);
  });

  it("is none where the server began the listing above the ledger asked, whose ledgers the next call asks for again", async () => {
    const ref = await reference();
    const live = { ...ref, signed: { ...ref.signed!, lastLedgerSequence: null } };
    const short: XrplReader = { ...serverOf(unpaid), accountTx: async (_a, range) => ({ transactions: [], min: ISSUED + 50, max: range.max }) };
    const a = await exactXrpl.status(live, short, query);
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(a).not.toHaveProperty("search");
  });

  it("is read on from by a server that keeps a recent window of ledgers: absence-unproven, never history-gap", async () => {
    const ref = await reference();
    const first = await exactXrpl.status({ ...ref, signed: { ...ref.signed!, lastLedgerSequence: ISSUED + 105 } }, serverOf(unpaid), query);
    const search = (first as { search: XrplCursor }).search;
    const recent: XrplReader = {
      ...serverOf({ validated: ISSUED + 1120, ledger: async () => ({ notFound: true }) }),
      server: async () => ({ validated: ISSUED + 1120, completeLedgers: `${ISSUED + 50}-${ISSUED + 1120}` }),
    };
    expect(await exactXrpl.status({ ...ref, signed: { ...ref.signed!, lastLedgerSequence: ISSUED + 105 } }, recent, { ...query, search })).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
    });
  });
});

/** The payer's payment for the same sale under `Sequence`, carrying H, at `ledger`. */
const retried = (Sequence: number, ledger: number): XrplLanded =>
  landed(resigned((V.V2.blob as string).replace("2400000007", `24${Sequence.toString(16).padStart(8, "0").toUpperCase()}`)), { ledgerIndex: ledger, delivered: "1000000" });

// A search read to its end that could not answer `failed` gave no position, or one the caller already held: the payer's
// retry that landed above that end was then found by no later call.
describe("x402/exact/xrpl: a search that something holds back from failed goes on looking above its end", () => {
  const took = own(7, ISSUED + 10);
  const others = [own(8, ISSUED + 20), own(9, ISSUED + 30)];
  it.each([
    ["the transaction that took the sequence number, which no page holds", [took, ...others], [took.hash]],
    ["a transaction the listing leaves out", [took, ...others], [others[0]!.hash]],
    ["a transaction that does not decode", [took, landed("00FF", { ledgerIndex: ISSUED + 20 }), others[1]!], []],
  ] as const)("%s: the payer's retry after the end settles", async (_case, txs, omitted) => {
    const ref = await reference();
    const at = (validated: number, landedSince: readonly XrplLanded[], pages: number): XrplReader => {
      const r = serverOf({ validated, txs: [...txs, ...landedSince], page: 1, pages });
      return { ...r, accountTx: async (...a) => r.accountTx(...a).then((p) => ({ ...p, transactions: p.transactions.filter((t) => !(omitted as readonly string[]).includes(t.hash)) })) };
    };
    const held = await exactXrpl.status(ref, at(ISSUED + 40, [], 1), query);
    expect(held).toMatchObject({ state: "pending", search: { end: ISSUED + 40 }, rangeLeft: true });
    const first = (held as { search: XrplCursor }).search;
    const whole = await exactXrpl.status(ref, at(ISSUED + 50, [], Infinity), { ...query, search: first });
    expect(whole).toMatchObject({ state: "pending", rangeLeft: false });
    const retry = retried(10, ISSUED + 60);
    // The caller keeps the position it holds where an answer gives none.
    const kept = (whole as { search?: XrplCursor }).search ?? first;
    for (const q of [query, { ...query, search: kept }]) {
      expect(await exactXrpl.status(ref, at(ISSUED + 80, [retry], Infinity), q)).toMatchObject({ state: "settled", transaction: retry.hash });
    }
  });
});

// A search position was taken for any payment's: one past another sale's landed payment, its counts holding that
// payment's own sequence number, answered `failed` for the sale it paid.
describe("x402/exact/xrpl: a search position of another payment's search", () => {
  const unparseable = { state: "unreadable", reason: "unparseable", foreign: [] };
  const other = async (): Promise<XrplRef> => ({ ...(await reference()), transaction: "AB".repeat(32), h: `0x${"11".repeat(32)}`, signed: { ...(await reference()).signed!, lastLedgerSequence: null } });

  it("of the same payer, payee and issue ledger, past this sale's payment: unparseable, never failed", async () => {
    // Its Sequence 7 taken by the payment for this sale, V2's retry at 8 paying it too late to be read here.
    const ref = await reference();
    const txs = [own(7, ISSUED + 10), retried(8, ISSUED + 20)];
    const theirs = await exactXrpl.status({ ...(await other()), signed: { ...ref.signed!, sequence: 9, lastLedgerSequence: null } }, serverOf({ validated: ISSUED + 40, txs }), query);
    expect(theirs).toMatchObject({ state: "pending", reason: "instrument-live", search: { ledger: ISSUED + 41, counted: { sequence: 2, tickets: 0 } } });
    const search = (theirs as { search: XrplCursor }).search;
    expect(await exactXrpl.status(ref, serverOf({ ...unpaid, txs }), { ...query, search })).toStrictEqual(unparseable);
    expect(await exactXrpl.status(ref, serverOf({ ...unpaid, txs }), query)).toMatchObject({ state: "settled", transaction: txs[1]!.hash });
  });

  it.each<[string, (at: XrplCursor, ref: XrplRef) => unknown]>([
    ["of another transaction", (at, ref) => positionFor({ ...ref, transaction: "AB".repeat(32) }, at)],
    ["of another H", (at, ref) => positionFor({ ...ref, h: `0x${"11".repeat(32)}` }, at)],
    ["of another payee", (at, ref) => positionFor({ ...ref, payee: PAYER }, at)],
    ["of another position at issue", (at, ref) => positionFor({ ...ref, position: { number: ISSUED - 1, hash: ANOTHER } }, at)],
    ["whose end a writer changed", (at) => ({ ...at, end: ISSUED + 50 })],
    ["whose counts a writer changed", (at) => ({ ...at, counted: { sequence: 1, tickets: 0 } })],
    ["with no check", ({ check: _, ...at }) => at],
  ])("%s: unparseable", async (_case, edit) => {
    const ref = await reference();
    const good = positionFor(ref, { ledger: ISSUED + 30, counted: { sequence: 0, tickets: 0 }, end: ISSUED + 60 });
    expect(await exactXrpl.status(ref, serverOf(unpaid), { ...query, search: edit(good, ref) as XrplCursor })).toStrictEqual(unparseable);
    expect(await exactXrpl.status(ref, serverOf(unpaid), { ...query, search: good })).toMatchObject({ state: "failed", through: ISSUED + 60 });
  });
});

// A position on a channel's thread named any transaction and any ledger: one in a ledger before the bound answered
// `failed`, `before-position`, having read `server_info` alone. The step is read, and held to be one of the channel's.
// At coverage `none` the bound is the agreement the option states, here settled by the issue ledger, 950.
describe("x402/upto/xrpl: a thread step a search position carries, in a ledger before the agreement's", () => {
  const U = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
  const CHANNEL = (U.status.rows[0] as { channel: string }).channel;
  const ref = { network: "xrpl:1" as const, channel: CHANNEL, payer: U.fixed.P.payload.payer as string, payee: U.fixed.O.payTo as string, position: issuedAt(950), agreement: { position: issuedAt(950) } };
  const STEP = txHash(V.V2.blob);
  const at = { ...query, search: positionFor(ref, { ledger: 940, previous: STEP }) };
  const serving = (step: XrplLanded): XrplReader => xrplReader({ tx: async () => step });

  it("that is no step of the channel's is unparseable, never failed", async () => {
    expect(await uptoXrpl.status(ref, serving(landed(V.V2.blob, { ledgerIndex: 940 })), at)).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("a position of another channel's read is unparseable, never failed", async () => {
    const step = landed(V.V2.blob, { ledgerIndex: 940, modifiedChannels: [{ id: CHANNEL, previousTxn: "CD".repeat(32), previousLedger: 930 }] });
    const theirs = positionFor({ ...ref, channel: "CD".repeat(32) }, { ledger: 940, previous: STEP });
    expect(await uptoXrpl.status(ref, serving(step), { ...query, search: theirs })).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("that modified the channel shows its create there or before: before-position", async () => {
    const step = landed(V.V2.blob, { ledgerIndex: 940, modifiedChannels: [{ id: CHANNEL, previousTxn: "CD".repeat(32), previousLedger: 930 }] });
    expect(await uptoXrpl.status(ref, serving(step), at)).toStrictEqual({ state: "failed", reason: "before-position", finality: "validated", through: 1000, foreign: [] });
  });
  // A position is bound to the agreement the reference states (read-status rule 19): one a read under another agreement
  // wrote, of the same channel and position at issue, is another payment's, which the agreement read here would place.
  it("a position of a read under another agreement is unparseable, never failed", async () => {
    // The read under an agreement settled by ledger 920 follows the thread from the entry's step, at 940, to the one it
    // names at 930, which the server does not find: it answers at that step, the position bound to its own agreement.
    const other = { ...ref, agreement: { position: issuedAt(920) } };
    const step = landed(V.V2.blob, { ledgerIndex: 940, modifiedChannels: [{ id: CHANNEL, previousTxn: "CD".repeat(32), previousLedger: 930 }] });
    const reader = xrplReader({
      channel: async () => ({ account: ref.payer, destination: ref.payee, amount: "1000000", previousTxn: STEP, previousLedger: 940 }),
      tx: async (h) => (h === STEP ? step : { notFound: true, searchedAll: true }),
    });
    const theirs = await uptoXrpl.status(other, reader, query);
    expect(theirs).toMatchObject({ state: "pending", reason: "search-incomplete", search: { ledger: 930, previous: "CD".repeat(32) } });
    // Given back under the agreement settled by 950, which would place the step at 930 before it: another payment's.
    const search = (theirs as { search: XrplCursor }).search;
    expect(await uptoXrpl.status(ref, reader, { ...query, search })).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});
