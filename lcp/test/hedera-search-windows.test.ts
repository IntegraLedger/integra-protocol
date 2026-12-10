// The search for H against the public mainnet mirror's account pages, as recorded in
// fixtures/hedera-mainnet-empty-windows.json: the mirror pages an account in 60-day windows, and a window that holds none
// of the account's transactions is answered with no transaction and a `next` link whose `timestamp=gt:` lower bound is
// that window's end. The transaction is a real failed transfer, so the read goes on to the search. Every page of the
// search names a witness beside the payer (x402-exact-hedera.md, rule 13), and nothing shows that the view answering an
// empty window held the window's end until a page lists a witness within it: a read with no witness asks no page and
// holds where it is, and a `next` link is followed only within the search's range and only forward. The recording holds
// the payer's pages alone, which no read asks, and no answer to the requests the witnesses are read by; a page asked
// here that the recording does not hold is refused, or answered as the test states.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactHedera, type HederaReader, type MirrorEntry, type MirrorPage } from "../src/hedera.js";
import { blockEndingAt, NO_WALK } from "./hedera-blocks.js";

interface Recorded {
  transactionId: string;
  latest: string;
  byId: { transactions: MirrorEntry[] };
  pages: { request: string; answer: { transactions: MirrorEntry[]; links: { next: string | null } } }[];
}
const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-mainnet-empty-windows.json", import.meta.url), "utf8")) as Recorded;
const ENTRY = F.byId.transactions.find((e) => e.nonce === 0)!;
const PAYER = F.transactionId.split("-")[0]!;

/**
 * The mirror as recorded, archival unless `oldest` is given, with the account creations `created` gives and no newest
 * transaction; each account page asked for is counted in `asked`, and answered by `page` where it is given.
 */
function mirror(
  o: { oldest?: string; created?: MirrorEntry[] | "refused"; newest?: "refused"; page?: (after: string, until: string) => MirrorPage | undefined } = {},
) {
  const asked: string[] = [];
  const reader: HederaReader = {
    network: "hedera:mainnet",
    transactions: async () => F.byId.transactions,
    newestBlock: async () => blockEndingAt(F.latest),
    ...NO_WALK,
    oldest: async () => o.oldest ?? "archival",
    created: async () => {
      if (o.created === "refused") throw new Error("refused");
      return o.created ?? [];
    },
    newest: async () => {
      if (o.newest === "refused") throw new Error("refused");
      return [];
    },
    accountTransactions: async (q) => {
      asked.push(q.after);
      if (q.account !== PAYER) throw new Error("not recorded");
      const p = o.page?.(q.after, q.until);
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
/** The read, resumed where `search` is given from the search position whose `at` it is. */
const read = (reader: HederaReader, search?: string) =>
  exactHedera.status(REF as never, reader, { act: "payment", finality: "consensus", ...(search === undefined ? {} : { search: { at: search } }) } as never);

/** The lower bound of a recorded request (`gt:`), and of the page its `next` link names. */
const gt = (link: string) => new URLSearchParams(link.split("?")[1]).getAll("timestamp").find((t) => t.startsWith("gt:"))!.slice(3);
const boundOf = (i: number) => gt(F.pages[i]!.answer.links.next!);

/** An account creation at the recorded latest timestamp, crediting the account it creates: a witness the test gives. */
const WITNESS: MirrorEntry = {
  transaction_id: `0.0.2-${F.latest.split(".")[0]}-000000000`,
  name: "CRYPTOCREATEACCOUNT",
  entity_id: "0.0.9999",
  result: "SUCCESS",
  nonce: 0,
  scheduled: false,
  memo_base64: "",
  consensus_timestamp: F.latest,
  transfers: [
    { account: "0.0.2", amount: -100096926, is_approval: false },
    { account: "0.0.9999", amount: 100000000, is_approval: false },
  ],
};

describe("the search for H over the mirror's empty 60-day windows", () => {
  it("the mirror answers each window of the payer's pages with no transaction and a next link 60 days on", () => {
    expect(F.pages).toHaveLength(17);
    for (const p of F.pages) {
      expect(p.answer.transactions).toEqual([]);
      expect(BigInt(gt(p.answer.links.next!).split(".")[0]!) - BigInt(gt(p.request).split(".")[0]!)).toBe(60n * 86400n);
    }
  });

  it("with no witness the mirror answers, the read asks no page and holds at its position, from the start or from a window's lower bound", async () => {
    for (const search of [undefined, boundOf(7)]) {
      const m = mirror();
      expect(await read(m.reader, search)).toMatchObject({ state: "pending", reason: "search-incomplete", search: { at: search ?? "0.0" } });
      expect(m.asked).toEqual([]);
    }
  });

  // read-status rule 19: a `next` the read cannot follow, one that points back, names other accounts or has no bound, is
  // out of the reader's form and ends the search; where the call began there, the answer is unreadable, unparseable.
  // The read held the search pending at its start on every call. A window that ends past the witness was answered by a
  // view behind it, which clears: the search holds where it is.
  it("never moves past the page's witness, nor back, nor on a link for another account", async () => {
    const empty = (next: string): MirrorPage => ({ transactions: [], next });
    const link = (accounts: string, g: string) => `/api/v1/transactions?${accounts}&order=asc&limit=100&timestamp=lte:${F.latest}&timestamp=gt:${g}`;
    const both = `account.id=${PAYER}&account.id=0.0.9999`;
    const answers = async (next: string) => {
      const m = mirror({ created: [WITNESS], page: (after) => (after === "0.0" ? empty(next) : undefined) });
      const a = await read(m.reader);
      expect(m.asked).toEqual(["0.0"]);
      return a;
    };
    expect(await answers(link(both, "1896066647.592514104"))).toEqual({ state: "pending", reason: "search-incomplete", search: { at: "0.0" }, rangeLeft: true, foreign: [] });
    for (const next of [link(both, "0.0"), link("account.id=0.0.98&account.id=0.0.9999", "5184000.000000000"), `/api/v1/transactions?${both}`]) {
      expect(await answers(next)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
  });

  // read-status rule 18: with no position the read asks no history of the mirror. It answered `unreadable`,
  // `history-gap`, and asked no page, where the mirror's records begin after the start of the chain; it now lists from
  // the earliest history the mirror serves, as it lists an archival mirror, the first page asked from the start.
  it("a mirror that dropped the records before its oldest block is listed from the earliest history it serves, as an archival one is", async () => {
    const pruned = mirror({ oldest: "1735153305.000000000", created: [WITNESS] });
    const archival = mirror({ created: [WITNESS] });
    expect(await read(pruned.reader)).toEqual(await read(archival.reader));
    expect(pruned.asked).toEqual(["0.0"]);
    expect(archival.asked).toEqual(["0.0"]);
  });

  // read-status rule 19: the read of the entries under the id, made before the search, moves it nowhere, so a failure
  // that ends the search at the position the call began from is unreadable by its reason: the next call would make the
  // same reads and fail where this one did.
  it("a page the mirror refuses at the position the call began from is unreadable, transport", async () => {
    const m = mirror({ created: [WITNESS] });
    expect(await read(m.reader, boundOf(2))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(m.asked).toEqual([boundOf(2)]);
  });

  it("a witness read the mirror refuses, which leaves the search no page to ask, is unreadable, transport", async () => {
    const m = mirror({ created: "refused" });
    expect(await read(m.reader, boundOf(2))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(m.asked).toEqual([]);
  });

  // read-status rule 19: a page that lists no entry moves the search nowhere, so a read of the window's witness that the
  // mirror refuses after it ends the search at the position the call began from. The read ended the search there with
  // no reason, pending at that position on every call.
  it("a read of a window's witness the mirror refuses, after a page that lists no entry, is unreadable, transport", async () => {
    const link = `/api/v1/transactions?account.id=${PAYER}&account.id=0.0.9999&order=asc&limit=100&timestamp=lte:${F.latest}&timestamp=gt:${boundOf(3)}`;
    const m = mirror({ created: [WITNESS], newest: "refused", page: (after) => (after === boundOf(2) ? { transactions: [], next: link } : undefined) });
    expect(await read(m.reader, boundOf(2))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(m.asked).toEqual([boundOf(2)]);
  });
});
