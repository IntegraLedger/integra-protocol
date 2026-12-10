// Replays fixtures/hedera-witness-testnet.json: two reads of x402/exact/hedera on the Hedera testnet whose search for H
// is read to a witness (x402-exact-hedera.md, rule 13), through the public mirror's recorded answers. A view that lists
// an entry holds every transaction up to it, so a page that lists the witness's creation was answered by a view that
// holds the creation, and a search read to it proves absence up to it, whichever view answered each page. A view behind
// the creation answers the page without it. The creation lies 731 seconds before the mirror's latest timestamp, the head
// each read took, and a search is read whole only where a page lists the transaction at the head: the recording holds
// neither that transaction nor the page after the creation, so each read asks for them, is refused, and answers pending
// at the creation, where it answered failed when the creation was taken as the end of the search. Every answer is a
// recorded one; a request the recording does not hold is refused. The search that reads the listing is the one a read
// given no position makes (rule 13): each read here is given none, resumes that search at the recorded position, and
// reads the mirror as one that holds every record, so the recorded oldest block is not asked.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactHedera, type HederaReader, type MirrorBlock, type MirrorEntry } from "../src/hedera.js";
import { NO_WALK } from "./hedera-blocks.js";

interface Call {
  request: string;
  status?: number;
  headers: { "x-cluster-id": string; date: string };
  answer: Record<string, unknown>;
}
interface Read {
  reference: { transactionId: string; payer: string };
  query: { after: string };
  calls: Call[];
}
type Listing = { transactions: MirrorEntry[]; links: { next: string | null } };
const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-witness-testnet.json", import.meta.url), "utf8")) as {
  network: "hedera:testnet";
  A: Read & { behind: Call };
  B: Read;
};

const CREATED = (t: string) => `/api/v1/transactions?transactiontype=CRYPTOCREATEACCOUNT&result=success&timestamp=lte:${t}&order=desc&limit=100`;
const PAGE = (account: string, witness: string, after: string, until: string) =>
  `/api/v1/transactions?account.id=${account}&account.id=${witness}&timestamp=gt:${after}&timestamp=lte:${until}&order=asc&limit=100`;
const NEWEST = (t: string) => `/api/v1/transactions?timestamp=lte:${t}&order=desc&limit=1`;

/** The mirror as one read's recorded calls answer it, a request in `swap` answered by the call given there instead. */
function mirror(r: Read, swap: Record<string, Call> = {}) {
  const asked: string[] = [];
  const answer = (request: string): Call => {
    asked.push(request);
    const c = swap[request] ?? r.calls.find((x) => x.request === request);
    if (c === undefined) throw new Error(`no recorded answer for ${request}`);
    return c;
  };
  const reader: HederaReader = {
    network: F.network,
    transactions: async (id) => {
      const c = answer(`/api/v1/transactions/${id}`);
      return c.status === 404 ? null : (c.answer["transactions"] as MirrorEntry[]);
    },
    newestBlock: async () => (answer("/api/v1/blocks?order=desc&limit=1").answer as { blocks: MirrorBlock[] }).blocks[0]!,
    ...NO_WALK,
    oldest: async () => "archival",
    created: async (t) => (answer(CREATED(t)).answer as Listing).transactions,
    newest: async (t) => (answer(NEWEST(t)).answer as Listing).transactions,
    accountTransactions: async (q) => {
      const a = answer(PAGE(q.account, q.witness, q.after, q.until)).answer as Listing;
      return { transactions: a.transactions, next: a.links.next };
    },
  };
  return { reader, asked };
}
/** The read the recording made, given no position: the listing search resumed at the recorded position. */
const read = (r: Read, reader: HederaReader) => {
  const { after, ...query } = r.query;
  return exactHedera.status(r.reference as never, reader, { ...query, search: { at: after } } as never);
};
/** The requests the recording holds, but the oldest block's, which a read of a mirror that holds every record does not ask. */
const recorded = (r: Read) => r.calls.map((c) => c.request).filter((q) => q !== "/api/v1/blocks?order=asc&limit=1");
const listing = (r: Read, request: string) => r.calls.find((c) => c.request === request)!.answer as Listing;
/** The first creation of an answer that credits the account it creates: the witness the read takes. */
const witnessIn = (l: Listing) => l.transactions.find((t) => (t.transfers ?? []).some((x) => x.account === t.entity_id && x.amount > 0))!;

const A = F.A;
const PAYMENT = A.reference.transactionId;
const BUYER = A.reference.payer;
const ENTRY = (A.calls.find((c) => c.request === `/api/v1/transactions/${PAYMENT}`)!.answer["transactions"] as MirrorEntry[]).find((e) => e.nonce === 0)!;
const LATEST = (A.calls[0]!.answer as { blocks: { timestamp: { to: string } }[] }).blocks[0]!.timestamp.to;
const WITNESS = witnessIn(listing(A, CREATED(LATEST)));
const LAST_PAGE = PAGE(BUYER, WITNESS.entity_id!, A.query.after, WITNESS.consensus_timestamp);
/** What a read asks after its page lists the creation: the transaction at the head, then the page up to the head. */
const TO_HEAD = (r: Read, latest: string) => [NEWEST(latest), PAGE(r.reference.payer, WITNESS.entity_id!, WITNESS.consensus_timestamp, latest)];

describe("the search for H read to a witness, on the testnet buyer's account", () => {
  it("the buyer's page to the newest creation that credits its account lists the buyer's 24 entries and then the creation", () => {
    const page = listing(A, LAST_PAGE);
    expect(page.links.next).toBeNull();
    expect(page.transactions).toHaveLength(25);
    expect(page.transactions.at(-1)).toEqual(expect.objectContaining({ name: "CRYPTOCREATEACCOUNT", entity_id: "0.0.11804873", consensus_timestamp: WITNESS.consensus_timestamp }));
    const names = (e: MirrorEntry) => e.transaction_id!.startsWith(`${BUYER}-`) || [...(e.transfers ?? []), ...(e.token_transfers ?? [])].some((x) => x.account === BUYER);
    expect(page.transactions.slice(0, -1).every(names)).toBe(true);
    expect(names(page.transactions.at(-1)!)).toBe(false);
    expect(page.transactions.map((e) => e.transaction_id)).toContain(PAYMENT);
  });

  it("the payment given as another act: the search, read to the witness's creation 731 s before the head, proves no absence after it: pending at the creation, never failed", async () => {
    expect(BigInt(LATEST.replace(".", "")) - BigInt(WITNESS.consensus_timestamp.replace(".", ""))).toBe(731_588_947_612n);
    const m = mirror(A);
    expect(await read(A, m.reader)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { at: WITNESS.consensus_timestamp },
      rangeLeft: true,
      foreign: [
        {
          transaction: PAYMENT,
          position: ENTRY.consensus_timestamp,
          signer: BUYER,
          moved: [{ asset: "0.0.429274", amount: "1", to: "0.0.11505933", transaction: PAYMENT, place: "0.0.429274/0.0.11505933" }],
          reason: "given",
        },
      ],
    });
    expect(m.asked).toEqual([...recorded(A), ...TO_HEAD(A, LATEST)]);
  });

  it("a view behind the buyer's last entry answers the page without it and without the witness: not read whole, held at the last entry listed", async () => {
    const behind = A.behind.answer as Listing;
    expect(behind.links.next).toBeNull();
    expect(behind.transactions).toEqual(listing(A, LAST_PAGE).transactions.slice(0, -2));
    const m = mirror(A, { [LAST_PAGE]: A.behind });
    expect(await read(A, m.reader)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { at: behind.transactions.at(-1)!.consensus_timestamp },
      rangeLeft: true,
      foreign: [
        {
          transaction: PAYMENT,
          position: ENTRY.consensus_timestamp,
          signer: BUYER,
          moved: [{ asset: "0.0.429274", amount: "1", to: "0.0.11505933", transaction: PAYMENT, place: "0.0.429274/0.0.11505933" }],
          reason: "given",
        },
      ],
    });
  });

  it("the id's read answered by a view behind the payment, the mirror's 404: the search lists the payment under the id and holds before it, never failed", async () => {
    const notFound = F.B.calls.find((c) => c.status === 404)!;
    expect(notFound.answer).toEqual({ _status: { messages: [{ message: "Not found" }] } });
    const m = mirror(A, { [`/api/v1/transactions/${PAYMENT}`]: notFound });
    expect(await read(A, m.reader)).toEqual({ state: "pending", reason: "search-incomplete", search: { at: A.query.after }, rangeLeft: true, foreign: [] });
    expect(m.asked.at(-1)).toBe(LAST_PAGE);
  });

  it("every answer names one cluster", () => {
    expect(new Set([...A.calls, A.behind, ...F.B.calls].map((c) => c.headers["x-cluster-id"])).size).toBe(1);
  });
});

describe("the search for H read to a witness across a window that lists no entry", () => {
  const B = F.B;

  it("the page cut at the window's end is asked again up to the newest creation in the window, then on to the read's witness, before the head: pending at the creation", async () => {
    const m = mirror(B);
    expect(await read(B, m.reader)).toEqual({ state: "pending", reason: "search-incomplete", search: { at: WITNESS.consensus_timestamp }, rangeLeft: true, foreign: [] });
    const latest = (B.calls[0]!.answer as { blocks: { timestamp: { to: string } }[] }).blocks[0]!.timestamp.to;
    expect(m.asked).toEqual([...recorded(B), ...TO_HEAD(B, latest)]);
    const pages = B.calls.filter((c) => c.request.includes("account.id=")).map((c) => c.answer as Listing);
    expect(pages.map((p) => p.transactions.length)).toEqual([0, 1, 1]);
    // The window: 60 days from the page's lower bound, the end its next page starts after.
    const end = new URLSearchParams(pages[0]!.links.next!.split("?")[1]).getAll("timestamp").find((t) => t.startsWith("gt:"))!.slice(3);
    expect(BigInt(end.split(".")[0]!) - BigInt(B.query.after.split(".")[0]!)).toBe(60n * 86400n);
    expect(pages[1]!.transactions[0]).toEqual(expect.objectContaining({ name: "CRYPTOCREATEACCOUNT", entity_id: "0.0.11380219" }));
    expect(BigInt(pages[1]!.transactions[0]!.consensus_timestamp.split(".")[0]!)).toBeLessThanOrEqual(BigInt(end.split(".")[0]!));
    expect(pages[2]!.transactions[0]).toEqual(expect.objectContaining({ name: "CRYPTOCREATEACCOUNT", entity_id: "0.0.11804873" }));
  });
});
