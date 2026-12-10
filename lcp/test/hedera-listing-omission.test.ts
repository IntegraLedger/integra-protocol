// x402-exact-hedera.md, rule 13, and read-status rule 25: the search for H reads the Mirror Node's listing of the
// buyer's transactions, and a page that lists its witness shows only that the view answering it reached the witness,
// nothing of a row the view left out. A landed, final payment that every page leaves out was answered `failed`: the
// search, read whole to the transaction at the head, had found nothing, and was taken to prove absence.
//
// The mirror is read A of fixtures/hedera-witness-testnet.json, the Hedera testnet buyer 0.0.11505932's token payment
// 0.0.11505931-1794955079-000000000, valid 120 s, landed at 1794955091.907114063 carrying H, read three weeks after its
// validity passed. Its pages are answered from the recorded last page (the buyer's 24 entries after the position, then
// the witness's creation) and one transaction at the mirror's latest consensus timestamp, crediting an account the
// recording names nowhere: the recording holds no transaction at the head, so each read here is given one, and the read
// reaches the head's witness, as a read through the public mirror does. The id's read answers the mirror's recorded 404
// where a case says so, as a view behind the payment answers it. Each case asserts the answer rule 13 gives and that it
// is never `failed`, and that the read made the reads the case is about. The search of rule 13 that reads the listing is
// the one a read given no position makes: each read here is given none, resumes that search at the recorded position, and
// reads a mirror that holds every record.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactHedera, type HederaReader, type MirrorEntry } from "../src/hedera.js";
import { blockEndingAt, NO_WALK } from "./hedera-blocks.js";

interface Call {
  request: string;
  status?: number;
  answer: Record<string, unknown>;
}
interface Read {
  reference: Record<string, unknown> & { transactionId: string; payer: string; validStart: string; validDuration: number };
  query: { after: string };
  calls: Call[];
}
type Listing = { transactions: MirrorEntry[]; links: { next: string | null } };
type Page = { transactions: MirrorEntry[]; next: string | null };
type Q = { account: string; after: string; until: string; witness: string };
const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-witness-testnet.json", import.meta.url), "utf8")) as {
  network: "hedera:testnet";
  A: Read & { behind: Call };
  B: Read;
};
const A = F.A;
const PAYMENT = A.reference.transactionId;
const BUYER = A.reference.payer;
/** The payment read as the act asked about, after its validity passed, the search resumed at the recorded position. */
const QUERY = { act: "payment" as const, finality: "consensus" as const, search: { at: A.query.after } };
const recorded = (request: string): Call => {
  const c = A.calls.find((x) => x.request === request);
  if (c === undefined) throw new Error(`no recorded answer for ${request}`);
  return c;
};
const CREATED = (t: string) => `/api/v1/transactions?transactiontype=CRYPTOCREATEACCOUNT&result=success&timestamp=lte:${t}&order=desc&limit=100`;
const block = (request: string) => (recorded(request).answer as { blocks: { timestamp: { from: string; to: string } }[] }).blocks[0]!.timestamp;
const LATEST = block("/api/v1/blocks?order=desc&limit=1").to;
const LAST_PAGE = A.calls.filter((c) => c.request.includes("account.id=")).at(-1)!;
const POOL = (LAST_PAGE.answer as unknown as Listing).transactions;
const NOT_FOUND = F.B.calls.find((c) => c.status === 404)!;
const key = (t: string) => {
  const [s, n = "0"] = t.split(".");
  return BigInt(s!) * 1_000_000_000n + BigInt(n.padEnd(9, "0"));
};
const names = (e: MirrorEntry, account: string) =>
  e.transaction_id!.startsWith(`${account}-`) || [...(e.transfers ?? []), ...(e.token_transfers ?? [])].some((x) => x.account === account);

/** The account the transaction at the head credits, named nowhere in the recording. */
const W = "0.0.99999999";
const [hs, hn] = LATEST.split(".") as [string, string];
/** The transaction at the mirror's latest consensus timestamp: the head's witness, which `newest` names. */
const HEAD = {
  transaction_id: `0.0.98-${hs}-${hn}`,
  name: "CRYPTOTRANSFER",
  result: "SUCCESS",
  nonce: 0,
  scheduled: false,
  memo_base64: "",
  consensus_timestamp: LATEST,
  entity_id: null,
  charged_tx_fee: 1,
  transfers: [
    { account: "0.0.98", amount: -1, is_approval: false },
    { account: W, amount: 1, is_approval: false },
  ],
  token_transfers: [],
  staking_reward_transfers: [],
} as unknown as MirrorEntry;
const ALL = [...POOL, HEAD];
const PAY_AT = key(POOL.find((e) => e.transaction_id === PAYMENT)!.consensus_timestamp);

/** The page a view holding every entry answers: the entries in range naming either account asked. */
const pageOf = (q: Q): Page => ({
  transactions: ALL.filter(
    (e) =>
      key(e.consensus_timestamp) > key(q.after) &&
      key(e.consensus_timestamp) <= key(q.until) &&
      (names(e, q.account) || e.entity_id === q.witness || names(e, q.witness)),
  ),
  next: null,
});

/**
 * The recorded mirror of read A: the id `presented` answered 404 where `idNotFound`, each page changed by `f`; every read
 * recorded in `asked`, and every page served in `served`.
 */
function mirror(idNotFound: boolean, f: (p: Page) => Page = (p) => p, presented = PAYMENT) {
  const asked: string[] = [];
  const served: Page[] = [];
  const reader: HederaReader = {
    network: F.network,
    transactions: async (id) => {
      asked.push(`id ${id}`);
      const c = idNotFound && id === presented ? NOT_FOUND : recorded(`/api/v1/transactions/${id}`);
      return c.status === 404 ? null : (c.answer["transactions"] as MirrorEntry[]);
    },
    newestBlock: async () => blockEndingAt(LATEST),
    ...NO_WALK,
    oldest: async () => "archival",
    created: async (t) => {
      asked.push(`created ${t}`);
      return (recorded(CREATED(t)).answer as unknown as Listing).transactions;
    },
    newest: async (t) => {
      asked.push(`newest ${t}`);
      return ALL.filter((e) => key(e.consensus_timestamp) <= key(t)).slice(-1);
    },
    accountTransactions: async (q) => {
      asked.push(`page ${q.account} ${q.witness} ${q.after} ${q.until}`);
      const p = f(pageOf(q));
      served.push(p);
      return p;
    },
  };
  return { reader, asked, served };
}
const read = (reader: HederaReader, ref: object = A.reference) => exactHedera.status(ref as never, reader, QUERY as never);
const omit = (p: Page, drop: (e: MirrorEntry) => boolean): Page => ({ ...p, transactions: p.transactions.filter((e) => !drop(e)) });
/** The page up to the head, asked with the head's witness's account: the read reached the transaction at the head. */
const toHead = (asked: readonly string[]) => asked.some((a) => a.startsWith(`page ${BUYER} ${W} `) && a.endsWith(` ${LATEST}`));
const listsPayment = (p: Page) => p.transactions.some((e) => e.transaction_id === PAYMENT);

describe("a payment the mirror's listing leaves out, read through x402/exact/hedera's search to the head", () => {
  it("the recorded mirror, whole, answers the payment settled by its id, with no search", async () => {
    const m = mirror(false);
    expect(await read(m.reader)).toMatchObject({ state: "settled", transaction: PAYMENT });
    expect(m.served).toEqual([]);
  });

  it("the id's read answers 404 and every page omits the payment's entry, the head's witness listed: absence-unproven, never failed", async () => {
    const m = mirror(true, (p) => omit(p, (e) => e.transaction_id === PAYMENT));
    const a = await read(m.reader);
    expect(a.state).not.toBe("failed");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { at: LATEST }, rangeLeft: false, foreign: [] });
    expect(m.asked).toContain(`newest ${LATEST}`);
    expect(toHead(m.asked)).toBe(true);
    expect(m.served.length).toBeGreaterThan(0);
    expect(m.served.some(listsPayment)).toBe(false);
    expect(m.served.some((p) => p.transactions.some((e) => e.consensus_timestamp === LATEST))).toBe(true);
  });

  it("the id's read answers 404 and every page lists none of the buyer's entries, the witnesses listed: absence-unproven, never failed", async () => {
    const m = mirror(true, (p) => omit(p, (e) => names(e, BUYER)));
    const a = await read(m.reader);
    expect(a.state).not.toBe("failed");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { at: LATEST }, rangeLeft: false, foreign: [] });
    expect(toHead(m.asked)).toBe(true);
    expect(m.served.flatMap((p) => p.transactions).some((e) => names(e, BUYER))).toBe(false);
  });

  it("the id's read answers 404 and the pages are whole: the page lists the payment under its id, and the search holds before it", async () => {
    const m = mirror(true);
    const a = await read(m.reader);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", search: { at: A.query.after }, rangeLeft: true, foreign: [] });
    expect(m.served.some(listsPayment)).toBe(true);
  });

  it("the id's read answers 404 and the page lists the payment with its memo left out: the search holds before it", async () => {
    const m = mirror(true, (p) => ({ ...p, transactions: p.transactions.map((e) => (e.transaction_id === PAYMENT ? { ...e, memo_base64: "" } : e)) }));
    const a = await read(m.reader);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", search: { at: A.query.after }, rangeLeft: true, foreign: [] });
    expect(m.served.some(listsPayment)).toBe(true);
  });

  it("the id's read answers 404 and every page is from a view behind the payment, holding neither it nor the witnesses: not read whole", async () => {
    const m = mirror(true, (p) => omit(p, (e) => key(e.consensus_timestamp) >= PAY_AT));
    const a = await read(m.reader);
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(m.served.length).toBeGreaterThan(0);
    expect(toHead(m.asked)).toBe(false);
  });

  // The presented id one second earlier, which never reached consensus: its 404 is true, and the payment that landed,
  // under its own id and carrying H, is the buyer's retry, the act asked about under another single-use value
  // (read-status rule 7).
  const RETRY_REF = { ...A.reference, transactionId: "0.0.11505931-1794955078-000000000", validStart: "1794955078.000000000" };

  it("a retry the pages list, the presented id never landed: settled on the retry", async () => {
    const m = mirror(true, (p) => p, RETRY_REF.transactionId);
    expect(await read(m.reader, RETRY_REF)).toMatchObject({ state: "settled", transaction: PAYMENT, presented: "no" });
    expect(m.asked).toContain(`id ${RETRY_REF.transactionId}`);
  });

  it("a retry every page leaves out, the presented id never landed, the head's witness listed: absence-unproven, never failed", async () => {
    const m = mirror(true, (p) => omit(p, (e) => e.transaction_id === PAYMENT), RETRY_REF.transactionId);
    const a = await read(m.reader, RETRY_REF);
    expect(a.state).not.toBe("failed");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { at: LATEST }, rangeLeft: false, foreign: [] });
    expect(toHead(m.asked)).toBe(true);
    expect(m.served.some(listsPayment)).toBe(false);
  });
});
