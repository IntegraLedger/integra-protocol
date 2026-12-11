// The settler's Stellar reader (`stellarNode(...).reader`, modules/stellar/node.ts) and lcp's search over it, against
// Stellar RPC answers recorded from a testnet RPC (fixtures/stellar-testnet-events-by-cursor.json): `getEvents` from
// ledger 5775416, the first page by its ledger range (`endLedger` 6012739) and each later page by the cursor the one
// before returned, until the cursor reached the end; `getNetwork`; and `getTransaction` of each transaction the pages
// named. The RPC scans at most 10,000 ledgers per call, so a page that matched nothing in its window is short, even
// empty, and still carries a cursor that names the last ledger it scanned. The payment the search is to find,
// e64c72eb…, is at ledger 5785516: on the second page.
//
// The head the search reads (`getLatestLedger`) is the recording's end ledger less one, the last ledger its range asked
// for. A range or a cursor the recording did not ask is answered by `windowed`, an RPC built from the recorded events
// that scans as the recording shows the RPC scanning; the first test shows it answers the recorded walk as recorded.
import { stellarLocate, transferEventTopics, type StellarEventRow } from "@integraledger/lcp/stellar";
import { afterEach, describe, expect, it } from "vitest";
import { stellarNode } from "../src/modules/stellar/node.js";
import { fixture, HANG, stub, type Stub } from "./support.js";

interface Recorded {
  method: string;
  params: Record<string, unknown>;
  result: Record<string, unknown>;
}
const F = fixture("stellar-testnet-events-by-cursor.json") as {
  buyer: string;
  payment: string;
  paymentLedger: number;
  network: "stellar:testnet";
  endLedger: number;
  calls: Recorded[];
};
const HEAD = F.endLedger - 1;
const PAGES = F.calls.filter((c) => c.method === "getEvents");
const EVENTS = PAGES.flatMap((c) => c.result["events"] as (StellarEventRow & Record<string, unknown>)[]);
const TRANSACTIONS = new Set(EVENTS.map((e) => e.txHash));
const NETWORK = F.calls.find((c) => c.method === "getNetwork")!.result;
const WINDOW = 10_000;
const LIMIT = 100;
const RANGE = { oldestLedger: 4805032, latestLedger: 6014631 };

const ledgerOfCursor = (c: string): number => Number(BigInt(c.split("-")[0]!) >> 32n);
const scannedThrough = (ledger: number): string => `${((BigInt(ledger) << 32n) | 0xffffffffn).toString().padStart(19, "0")}-4294967295`;

/** The events page an RPC that scans `WINDOW` ledgers per call answers from `from` (inclusive), or after `cursor`. */
function windowed(params: Record<string, unknown>): Record<string, unknown> {
  const pagination = params["pagination"] as { cursor?: string; limit: number };
  let from: number;
  let after = "";
  if (pagination.cursor !== undefined) {
    after = pagination.cursor;
    // As recorded: a page after a cursor scans the 10,000 ledgers from the cursor's own ledger, past the cursor.
    from = ledgerOfCursor(after);
  } else from = params["startLedger"] as number;
  const end = Math.min(from + WINDOW - 1, RANGE.latestLedger);
  const rows = EVENTS.filter((e) => e.ledger >= from && e.ledger <= end && e.id > after).slice(0, LIMIT);
  const cursor = rows.length === LIMIT ? rows.at(-1)!.id : scannedThrough(end);
  return { events: rows, cursor, ...RANGE };
}

/** The recorded answer to a call as the reader sends it, or `windowed`'s where the recording holds none. */
function answer(method: string, params: Record<string, unknown>): unknown {
  if (method === "getNetwork") return { result: NETWORK };
  if (method === "getLatestLedger") return { result: { id: "", protocolVersion: 23, sequence: HEAD } };
  if (method === "getTransaction") {
    const t = F.calls.find((c) => c.method === "getTransaction" && c.params["hash"] === params["hash"]);
    return { result: t?.result ?? { status: "NOT_FOUND", ...RANGE } };
  }
  if (method === "getEvents") {
    const key = JSON.stringify(params);
    const t = PAGES.find((c) => JSON.stringify(c.params) === key);
    return { result: t?.result ?? windowed(params) };
  }
  return { error: { code: -32601, message: "method not found" } };
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

async function rpcAs(over: (method: string, params: Record<string, unknown>) => unknown = () => undefined): Promise<Stub> {
  node = await stub(async (_p, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown> };
    return (await over(method, params)) ?? answer(method, params);
  });
  return node;
}

const topics = transferEventTopics(F.buyer) as string[][];
const START = F.paymentLedger - 10_100;

describe("the recorded RPC and the model of it agree", () => {
  it("each recorded page is what `windowed` answers for the same call", () => {
    for (const p of PAGES) {
      const want = p.result as { events: { id: string }[]; cursor: string };
      const got = windowed(p.params) as { events: { id: string }[]; cursor: string };
      expect(got.events.map((e) => e.id)).toEqual(want.events.map((e) => e.id));
      if (ledgerOfCursor(want.cursor) < RANGE.latestLedger) expect(got.cursor).toBe(want.cursor);
    }
    expect(PAGES.length).toBe(24);
    expect(TRANSACTIONS.size).toBe(8);
  });
});

describe("Stellar: a short getEvents page with a cursor is not the end of the range", () => {
  it("the reader passes on the cursor of the recorded empty first page, which scanned through ledger 5785415 only", async () => {
    const rpc = await rpcAs();
    const reader = stellarNode(rpc.url).reader(performance.now() + 10_000);
    const page = await reader.events({ fromLedger: START, toLedger: HEAD, topics });
    expect(page.events).toEqual([]);
    expect(page.cursor).toBe(PAGES[0]!.result["cursor"]);
    const next = await reader.events({ fromLedger: START, toLedger: HEAD, topics, cursor: page.cursor! });
    expect(next.events.map((e) => e.txHash)).toContain(F.payment);
  });

  it("the page whose cursor reaches the head ends the walk", async () => {
    const rpc = await rpcAs();
    const reader = stellarNode(rpc.url).reader(performance.now() + 10_000);
    const last = PAGES.at(-2)!.result["cursor"] as string;
    const page = await reader.events({ fromLedger: START, toLedger: HEAD, topics, cursor: last });
    expect(page.cursor).toBeUndefined();
  });

  it("the search from 10,100 ledgers before the payment meets it", async () => {
    const rpc = await rpcAs();
    const s = await stellarLocate({ network: F.network, buyer: F.buyer, fromLedger: START }, stellarNode(rpc.url).reader(performance.now() + 20_000));
    expect(s).not.toHaveProperty("unreadable");
    const found = s as Exclude<typeof s, { unreadable: unknown }>;
    expect(found.candidates.map((c) => c.transaction)).toContain(F.payment);
  });

  it("resumed from the position each search returns, the searches meet every recorded transaction, read through only at the head, and never give a position past a ledger the RPC scanned", async () => {
    const scanned: number[] = [];
    const rpc = await rpcAs((method, params) => {
      if (method !== "getEvents") return undefined;
      const a = answer(method, params) as { result: { cursor: string } };
      scanned.push(ledgerOfCursor(a.result.cursor));
      return a;
    });
    const met = new Set<string>();
    let search: string | undefined;
    let through = false;
    const positions: string[] = [];
    for (let pass = 0; pass < 10 && !through; pass++) {
      scanned.length = 0;
      const s = await stellarLocate(
        { network: F.network, buyer: F.buyer, fromLedger: START, ...(search === undefined ? {} : { search }) },
        stellarNode(rpc.url).reader(performance.now() + 20_000),
      );
      expect(s).not.toHaveProperty("unreadable");
      const r = s as Exclude<typeof s, { unreadable: unknown }>;
      for (const c of r.candidates) met.add(c.transaction);
      through = r.through;
      if (!through) {
        expect(r.at).toBeDefined();
        // The position resumes at or before the first ledger this search did not scan.
        expect(Number(BigInt(r.at!) >> 32n)).toBeLessThanOrEqual(Math.max(...scanned));
        expect(r.at).not.toBe(search);
        search = r.at;
        positions.push(r.at!);
      }
    }
    expect(through).toBe(true);
    expect([...met].sort()).toEqual([...TRANSACTIONS].sort());
    expect(positions.length).toBeGreaterThan(0);
  });

  it("a later page that gets no answer before the deadline keeps what the pages before it scanned, as a position", async () => {
    let pages = 0;
    const rpc = await rpcAs((method) => (method === "getEvents" && ++pages === 3 ? HANG : undefined));
    const s = await stellarLocate({ network: F.network, buyer: F.buyer, fromLedger: START }, stellarNode(rpc.url).reader(performance.now() + 2_000));
    expect(s).not.toHaveProperty("unreadable");
    const r = s as Exclude<typeof s, { unreadable: unknown }>;
    expect(r.through).toBe(false);
    expect(r.candidates.map((c) => c.transaction)).toContain(F.payment);
    // Two pages answered: the second scanned through ledger 5795414, so the search resumes in that ledger, not past it.
    expect(r.at).toBe(((5795414n << 32n) | (0xfffffn << 12n)).toString());
  });
});

describe("Stellar: a node whose events index is behind", () => {
  it("an events index one ledger behind the head the search read: not read through, and resumes at the first ledger it lacks", async () => {
    const rpc = await rpcAs((method, params) => {
      if (method !== "getEvents") return undefined;
      const a = answer(method, params) as { result: Record<string, unknown> };
      return { result: { ...a.result, latestLedger: HEAD - 1, cursor: scannedThrough(Math.min(ledgerOfCursor(a.result["cursor"] as string), HEAD - 1)) } };
    });
    let search: string | undefined;
    let last: Exclude<Awaited<ReturnType<typeof stellarLocate>>, { unreadable: unknown }> | undefined;
    for (let pass = 0; pass < 10; pass++) {
      const s = await stellarLocate(
        { network: F.network, buyer: F.buyer, fromLedger: START, ...(search === undefined ? {} : { search }) },
        stellarNode(rpc.url).reader(performance.now() + 20_000),
      );
      last = s as typeof last;
      if (last!.at === undefined || last!.at === search) break;
      search = last!.at;
    }
    expect(last!.through).toBe(false);
    expect(last!.at).toBe(((BigInt(HEAD) << 32n) | (1n << 12n)).toString());
  });
});

describe("Stellar: a page ends the range only by a cursor that shows the scan reached its end", () => {
  it("a short page with no cursor is out of form, never read through", async () => {
    const rpc = await rpcAs((method, params) => {
      if (method !== "getEvents") return undefined;
      const { cursor: _dropped, ...rest } = (answer(method, params) as { result: Record<string, unknown> }).result;
      return { result: rest };
    });
    const s = await stellarLocate({ network: F.network, buyer: F.buyer, fromLedger: START }, stellarNode(rpc.url).reader(performance.now() + 10_000));
    // The settler's reader rejects it as out of form, which lcp reads as a rejected read: never a search read through.
    expect(s).toHaveProperty("unreadable");
  });

  it("a short page whose cursor is the id of its last event, not the end of a scan, is followed", async () => {
    const first = (PAGES[1]!.result["events"] as { id: string; ledger: number }[])[0]!;
    // An RPC that stops a page at its first event in the last ledger asked for, its cursor that event's id.
    const rpc = await rpcAs((method) => (method === "getEvents" ? { result: { events: [first], cursor: first.id, ...RANGE } } : undefined));
    const page = await stellarNode(rpc.url).reader(performance.now() + 10_000).events({ fromLedger: START, toLedger: first.ledger, topics });
    expect(page.events.map((e) => e.id)).toEqual([first.id]);
    expect(page.cursor).toBe(first.id);
  });

  it("a reader whose cursor runs past the last ledger the search reads gives a position no further than that ledger", async () => {
    const head = 5_800_000;
    const reader = {
      passphrase: async () => NETWORK["passphrase"] as string,
      latestLedger: async () => ({ sequence: head }),
      transaction: async () => ({ status: "NOT_FOUND" as const, ...RANGE }),
      ledgerHash: async () => null,
      // Every page empty, its cursor 50,000 ledgers on: past the head the search read.
      events: async (f: { cursor?: string }) => ({
        events: [],
        cursor: scannedThrough(f.cursor === undefined ? head + 50_000 : ledgerOfCursor(f.cursor) + 50_000),
        oldestLedger: RANGE.oldestLedger,
        latestLedger: head,
      }),
    };
    const s = await stellarLocate({ network: F.network, buyer: F.buyer, fromLedger: START }, reader);
    const r = s as Exclude<typeof s, { unreadable: unknown }>;
    expect(r.through).toBe(false);
    expect(BigInt(r.at!)).toBeLessThanOrEqual((BigInt(head) << 32n) | (0xfffffn << 12n));
  });
});
