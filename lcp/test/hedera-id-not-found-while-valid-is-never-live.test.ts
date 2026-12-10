// x402-exact-hedera.md, rules 11 and 13, and read-status rules 22 and 25: no read shows a Hedera transaction id's
// state. The entries under the id are a lookup that a view behind the payment, or one that left it out, answers with
// the mirror's 404, so an id with no deciding entry is counted unconsumed only by that lookup and by the search for H,
// which prove no absence. While the id's validity was open the read answered such an id `pending`, `instrument-live`,
// making no search: a payment that landed and is final read as one that can still land.
//
// The mirror is read A of fixtures/hedera-witness-testnet.json, the Hedera testnet buyer 0.0.11505932's token payment
// 0.0.11505931-1794955079-000000000, valid 120 s from 1794955079, landed at 1794955091.907114063 carrying H. Here it
// is read 60 s into its validity: the mirror's latest consensus timestamp is 1794955139, the transaction at it one that
// credits an account the recording names nowhere (the head's witness), and the pages are answered from the recorded
// last page, the buyer's entries up to that timestamp. The id's read answers the mirror's recorded 404, as a view that
// left the payment out answers it. Each case asserts its answer and that the read asked for the pages it is about. The
// search that reads the listing is the one a read given no position makes (rule 13): each read here is given none,
// resumes that search at the recorded position, and reads a mirror that holds every record.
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
  A: Read;
  B: Read;
};
const A = F.A;
const PAYMENT = A.reference.transactionId;
const BUYER = A.reference.payer;
const QUERY = { act: "payment" as const, finality: "consensus" as const, search: { at: A.query.after } };
const recorded = (request: string): Call => {
  const c = A.calls.find((x) => x.request === request);
  if (c === undefined) throw new Error(`no recorded answer for ${request}`);
  return c;
};
const POOL = (A.calls.filter((c) => c.request.includes("account.id=")).at(-1)!.answer as unknown as Listing).transactions;
const NOT_FOUND = F.B.calls.find((c) => c.status === 404)!;
const key = (t: string) => {
  const [s, n = "0"] = t.split(".");
  return BigInt(s!) * 1_000_000_000n + BigInt(n.padEnd(9, "0"));
};
const names = (e: MirrorEntry, account: string) =>
  e.transaction_id!.startsWith(`${account}-`) || [...(e.transfers ?? []), ...(e.token_transfers ?? [])].some((x) => x.account === account);

/** The mirror's latest consensus timestamp: 60 s into the id's validity of 120 s, after the payment landed. */
const LATEST = `${BigInt(A.reference.validStart.split(".")[0]!) + 60n}.000000000`;
/** The account the transaction at the head credits, named nowhere in the recording. */
const W = "0.0.99999999";
const HEAD = {
  transaction_id: `0.0.98-${LATEST.split(".")[0]}-000000000`,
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
const ALL = [...POOL.filter((e) => key(e.consensus_timestamp) <= key(LATEST)), HEAD];

/** The page a view holding every entry answers: the entries in range naming either account asked. */
const pageOf = (q: Q): Page => ({
  transactions: ALL.filter(
    (e) => key(e.consensus_timestamp) > key(q.after) && key(e.consensus_timestamp) <= key(q.until) && (names(e, q.account) || names(e, q.witness)),
  ),
  next: null,
});

/** The mirror at `LATEST`, the id's read answering 404, each page changed by `f`; reads in `asked`, pages in `served`. */
function mirror(f: (p: Page) => Page = (p) => p) {
  const asked: string[] = [];
  const served: Page[] = [];
  const reader: HederaReader = {
    network: F.network,
    transactions: async (id) => {
      asked.push(`id ${id}`);
      const c = id === PAYMENT ? NOT_FOUND : recorded(`/api/v1/transactions/${id}`);
      return c.status === 404 ? null : (c.answer["transactions"] as MirrorEntry[]);
    },
    newestBlock: async () => blockEndingAt(LATEST),
    ...NO_WALK,
    oldest: async () => "archival",
    created: async (t) => {
      asked.push(`created ${t}`);
      return [];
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
const read = (reader: HederaReader) => exactHedera.status(A.reference as never, reader, QUERY as never);
const listsPayment = (p: Page) => p.transactions.some((e) => e.transaction_id === PAYMENT);

describe("a Hedera payment whose id the mirror answers 404 while the id is still valid", () => {
  it("the pages list the payment under its id: the two reads were answered by views that differ, and the search holds before it, search-incomplete, never instrument-live", async () => {
    const m = mirror();
    const a = await read(m.reader);
    expect("reason" in a ? a.reason : undefined).not.toBe("instrument-live");
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
    // The read asked for the buyer's pages, and a page listed the payment the id's read did not hold (rule 13).
    expect(m.served.some(listsPayment)).toBe(true);
  });

  it("every page leaves the payment out, the head's witness listed: absence-unproven, never instrument-live", async () => {
    const m = mirror((p) => ({ ...p, transactions: p.transactions.filter((e) => e.transaction_id !== PAYMENT) }));
    const a = await read(m.reader);
    expect("reason" in a ? a.reason : undefined).not.toBe("instrument-live");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { at: LATEST }, rangeLeft: false, foreign: [] });
    // The read asked for the buyer's pages up to the head with the head's witness, and every page left the payment out.
    expect(m.asked).toContain(`newest ${LATEST}`);
    expect(m.asked.some((x) => x.startsWith(`page ${BUYER} ${W} `) && x.endsWith(` ${LATEST}`))).toBe(true);
    expect(m.served.length).toBeGreaterThan(0);
    expect(m.served.some(listsPayment)).toBe(false);
  });
});
