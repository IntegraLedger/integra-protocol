// The search for H against the public mainnet mirror's account pages, as recorded in
// fixtures/hedera-mainnet-empty-windows.json: the mirror pages an account in 60-day windows, and a window that holds none
// of the account's transactions is answered with no transaction and a `next` link whose `timestamp=gt:` lower bound is
// that window's end. The transaction is a real failed transfer, so the read goes on to the search. The reader here has
// no `created`, so the search has no witness (x402-exact-hedera.md, rule 13): nothing shows that the view answering an
// empty window held the window's end, and the search holds where it is. Every page answered here is a recorded answer;
// a request the recording does not hold is refused.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactHedera, type HederaReader, type MirrorEntry, type MirrorPage } from "../src/hedera.js";

interface Recorded {
  transactionId: string;
  latest: string;
  byId: { transactions: MirrorEntry[] };
  pages: { request: string; answer: { transactions: MirrorEntry[]; links: { next: string | null } } }[];
}
const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-mainnet-empty-windows.json", import.meta.url), "utf8")) as Recorded;
const ENTRY = F.byId.transactions.find((e) => e.nonce === 0)!;
const PAYER = F.transactionId.split("-")[0]!;

/** The recorded page for a request's lower bound, by its `timestamp=gt:` value. */
function pageAfter(after: string): MirrorPage | undefined {
  const p = F.pages.find((r) => new URLSearchParams(r.request.split("?")[1]).getAll("timestamp").includes(`gt:${after}`));
  return p === undefined ? undefined : { transactions: p.answer.transactions, next: p.answer.links.next };
}

/** The mirror as recorded, archival unless `oldest` is given; each account page asked for is counted in `asked`. */
function mirror(o: { oldest?: string; page?: (after: string, until: string) => MirrorPage | undefined } = {}) {
  const asked: string[] = [];
  const reader: HederaReader = {
    network: "hedera:mainnet",
    transactions: async () => F.byId.transactions,
    latest: async () => F.latest,
    oldest: async () => o.oldest ?? "archival",
    accountTransactions: async (q) => {
      asked.push(q.after);
      if (q.account !== PAYER || q.until !== F.latest) throw new Error("not recorded");
      const p = (o.page ?? pageAfter)(q.after, q.until);
      if (p === undefined) throw new Error("not recorded");
      return p;
    },
  };
  return { reader, asked };
}

const REF = {
  network: "hedera:mainnet" as const,
  transactionId: F.transactionId,
  validStart: ENTRY.valid_start_timestamp,
  validDuration: Number(ENTRY.valid_duration_seconds),
  expectMemo: "",
  payer: PAYER,
  payee: "0.0.1001",
  presented: { nodes: [ENTRY.node], maxFee: ENTRY.max_fee, transfer: { hbar: [], tokens: [] } },
};
const read = (reader: HederaReader, search?: string) =>
  exactHedera.status(REF as never, reader, { act: "payment", finality: "consensus", ...(search === undefined ? {} : { search }) } as never);

/** The lower bound a recorded page's `next` link names. */
const boundOf = (i: number) => new URLSearchParams(F.pages[i]!.answer.links.next!.split("?")[1]).getAll("timestamp").find((t) => t.startsWith("gt:"))!.slice(3);

describe("the search for H over the mirror's empty 60-day windows", () => {
  it("with no witness within it, an empty window holds the search at its position, and the `next` link is not followed", async () => {
    const m = mirror();
    const a = (await read(m.reader)) as { state: string; reason?: string; search?: string };
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", search: "0.0" });
    expect(m.asked).toEqual(["0.0"]);
  });

  it("resumed from a window's lower bound, holds there", async () => {
    const m = mirror();
    const again = (await read(m.reader, boundOf(7))) as { state: string; search?: string };
    expect(again).toMatchObject({ state: "pending", search: boundOf(7) });
    expect(m.asked).toEqual([boundOf(7)]);
  });

  it("never moves past the read's latest timestamp, nor back, nor on a link for another account", async () => {
    const empty = (next: string): MirrorPage => ({ transactions: [], next });
    const link = (account: string, gt: string) => `/api/v1/transactions?account.id=${account}&order=asc&limit=100&timestamp=lte:${F.latest}&timestamp=gt:${gt}`;
    for (const next of [link(PAYER, "1896066647.592514104"), link(PAYER, "0.0"), link("0.0.98", "5184000.000000000"), "/api/v1/transactions?account.id=" + PAYER]) {
      const m = mirror({ page: (after) => (after === "0.0" ? empty(next) : undefined) });
      const a = (await read(m.reader)) as { state: string; search?: string };
      expect(a.state).toBe("pending");
      expect(a.search).toBe("0.0");
      expect(m.asked).toEqual(["0.0"]);
    }
  });

  it("a mirror that dropped the records the search starts at answers a history gap, and reads no page", async () => {
    const m = mirror({ oldest: "1735153305.000000000" });
    const a = (await read(m.reader)) as { state: string; reason?: string; search?: string };
    expect(a).toMatchObject({ state: "unreadable", reason: "history-gap" });
    expect(m.asked).toEqual([]);
  });

  it("a page the mirror refuses holds the position where it is", async () => {
    const m = mirror({ page: (after) => (after === boundOf(2) ? undefined : pageAfter(after)) });
    const a = (await read(m.reader, boundOf(2))) as { state: string; search?: string };
    expect(a).toMatchObject({ state: "pending", search: boundOf(2) });
    expect(m.asked).toEqual([boundOf(2)]);
  });
});
