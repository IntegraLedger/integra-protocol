// Replays fixtures/hedera-search-testnet.json: the read of an x402/exact/hedera payment on the Hedera testnet, an HTS
// transfer whose transaction id names the settler, which paid the fee, and whose `token_transfers` alone name the buyer,
// through the public mirror's recorded answers. Of the facts the search for H rests on (x402-exact-hedera.md, rule 13)
// the answers show two: the buyer's account page lists each transfer in which the buyer appears only in
// `token_transfers`, the payment among them, and the buyer's pages from its creation sum to the balances the mirror
// states for the account; and, of one block, that a mirror holding a block holds every transaction in it: the listing
// over the newest block, asked immediately after it, holds the block's count, to the timestamp the read takes as
// latest, the block's last transaction lying at that timestamp. Each answer names one cluster (x-cluster-id), which
// shows nothing of the database view behind it. A page shows how far its view holds only by listing a witness (rule 13),
// and every page names one; this recording holds no answer to the requests the witnesses are read by, so the reader
// refuses them and the read, with no witness to read to, asks no page; fixtures/hedera-witness-testnet.json holds the
// reads to a witness. Every answer is a recorded one; a request the recording does not hold is refused.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactHedera, type HederaReader, type MirrorEntry, type MirrorRow } from "../src/hedera.js";

interface Call {
  request: string;
  headers: { "x-cluster-id": string; date: string };
  answer: Record<string, unknown>;
}
interface Block {
  count: number;
  number: number;
  timestamp: { from: string; to: string };
}
type Listing = { transactions: MirrorEntry[]; links: { next: string | null } };
const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-search-testnet.json", import.meta.url), "utf8")) as {
  network: "hedera:testnet";
  payment: string;
  settler: string;
  buyer: string;
  payee: string;
  token: string;
  after: string;
  calls: Call[];
};

function answer<T>(request: string): T {
  const c = F.calls.find((x) => x.request === request);
  if (c === undefined) throw new Error(`no recorded answer for ${request}`);
  return c.answer as T;
}
const pageOf = (account: string, lower: string, until: string) =>
  `/api/v1/transactions?account.id=${account}&timestamp=${lower}&timestamp=lte:${until}&order=asc&limit=100`;

const NEWEST = answer<{ blocks: Block[] }>("/api/v1/blocks?order=desc&limit=1").blocks[0]!;
const OLDEST = answer<{ blocks: Block[] }>("/api/v1/blocks?order=asc&limit=1").blocks[0]!;
const LATEST = NEWEST.timestamp.to;
const ENTRY = answer<{ transactions: MirrorEntry[] }>(`/api/v1/transactions/${F.payment}`).transactions.find((e) => e.nonce === 0)!;
const SEARCH = answer<Listing>(pageOf(F.buyer, `gt:${F.after}`, LATEST));

/** The mirror as recorded; each account page the read asks for is counted in `asked` by its lower bound. */
function mirror() {
  const asked: string[] = [];
  const reader: HederaReader = {
    network: F.network,
    transactions: async (id) => answer<{ transactions: MirrorEntry[] }>(`/api/v1/transactions/${id}`).transactions,
    latest: async () => LATEST,
    oldest: async () => OLDEST.timestamp.from,
    created: async (t) => answer<Listing>(`/api/v1/transactions?transactiontype=CRYPTOCREATEACCOUNT&result=success&timestamp=lte:${t}&order=desc&limit=100`).transactions,
    newest: async (t) => answer<Listing>(`/api/v1/transactions?timestamp=lte:${t}&order=desc&limit=1`).transactions,
    accountTransactions: async (q) => {
      asked.push(q.after);
      const a = answer<Listing>(pageOf(`${q.account}&account.id=${q.witness}`, `gt:${q.after}`, q.until));
      return { transactions: a.transactions, next: a.links.next };
    },
  };
  return { reader, asked };
}

/** The payment presented, as the landed entry holds it: one body, for the node it names, moving the token alone. */
const row = (r: MirrorRow) => ({ account: r.account, amount: String(r.amount), isApproval: r.is_approval === true });
const REF = {
  network: F.network,
  transactionId: F.payment,
  validStart: ENTRY.valid_start_timestamp,
  validDuration: Number(ENTRY.valid_duration_seconds),
  expectMemo: Buffer.from(ENTRY.memo_base64!, "base64").toString("utf8"),
  payer: F.buyer,
  payee: F.payee,
  presented: { nodes: [ENTRY.node], maxFee: ENTRY.max_fee, transfer: { hbar: [], tokens: [{ token: F.token, rows: ENTRY.token_transfers!.map(row) }] } },
};
const read = (reader: HederaReader, query: Record<string, unknown>) =>
  exactHedera.status(REF as never, reader, { act: "payment", finality: "consensus", after: F.after, ...query } as never);

/** The buyer's rows of an entry: in `transfers`, and debiting it in `token_transfers`. */
const hbarRows = (e: MirrorEntry) => (e.transfers ?? []).filter((r) => r.account === F.buyer);
const tokenDebits = (e: MirrorEntry) => (e.token_transfers ?? []).filter((r) => r.account === F.buyer && r.amount < 0);

describe("the search for H over the testnet buyer's account, whose fee the settler paid", () => {
  it("lists each transfer in which the buyer appears only in token_transfers, the payment among them", () => {
    expect(REF.expectMemo).toMatch(/^lcp:sha256:0x[0-9a-f]{64}$/);
    expect(hbarRows(ENTRY)).toEqual([]);
    expect(tokenDebits(ENTRY)).toEqual([{ token_id: F.token, account: F.buyer, amount: -1, is_approval: false }]);
    const tokenOnly = SEARCH.transactions.filter((e) => hbarRows(e).length === 0 && tokenDebits(e).length > 0);
    expect(tokenOnly).toHaveLength(23);
    expect(tokenOnly.every((e) => e.transaction_id!.startsWith(`${F.settler}-`) && e.result === "SUCCESS")).toBe(true);
    expect(tokenOnly.map((e) => e.transaction_id)).toContain(F.payment);
    expect(SEARCH.links.next).toBeNull();
  });

  it("with the buyer's page from its creation, holds every change of the balances the mirror states for the account", () => {
    const account = answer<{
      account: string;
      deleted: boolean;
      created_timestamp: string;
      balance: { balance: number; timestamp: string; tokens: { token_id: string; balance: number }[] };
    }>(`/api/v1/accounts/${F.buyer}?transactions=false`);
    expect(account).toMatchObject({ account: F.buyer, deleted: false });
    const before = answer<Listing>(pageOf(F.buyer, `gte:${account.created_timestamp}`, F.after));
    expect(before.links.next).toBeNull();
    const entries = [...before.transactions, ...SEARCH.transactions];
    expect(entries[0]!.consensus_timestamp).toBe(account.created_timestamp);
    const sum = (rows: (e: MirrorEntry) => readonly MirrorRow[]) => entries.flatMap(rows).reduce((s, r) => s + r.amount, 0);
    expect(sum(hbarRows)).toBe(account.balance.balance);
    expect(sum((e) => (e.token_transfers ?? []).filter((r) => r.account === F.buyer && r.token_id === F.token))).toBe(
      account.balance.tokens.find((t) => t.token_id === F.token)!.balance,
    );
    expect(account.balance.tokens.map((t) => t.token_id)).toEqual([F.token]);
  });

  it("the listing over the newest block, asked immediately after it, holds the block's count, to the latest timestamp", () => {
    const listed = answer<Listing>(`/api/v1/transactions?timestamp=gte:${NEWEST.timestamp.from}&timestamp=lte:${LATEST}&order=asc&limit=100`);
    expect(listed.links.next).toBeNull();
    expect(listed.transactions).toHaveLength(NEWEST.count);
    expect(listed.transactions[0]!.consensus_timestamp).toBe(NEWEST.timestamp.from);
    expect(listed.transactions.at(-1)!.consensus_timestamp).toBe(LATEST);
  });

  it("every answer names one cluster", () => {
    expect(new Set(F.calls.map((c) => c.headers["x-cluster-id"])).size).toBe(1);
  });

  it("asked about the payment, the entry under the id settles it, and no page is read", async () => {
    const m = mirror();
    const a = await read(m.reader, {});
    expect(a).toMatchObject({ state: "settled", transaction: F.payment, position: ENTRY.consensus_timestamp, signer: F.buyer, presented: "yes", foreign: [] });
    expect(m.asked).toEqual([]);
  });

  // read-status rule 19: the read of the entries under the id has read the payment, so a witness read refused after it,
  // which leaves the search no witness, holds the search at its start; the read proves no absence.
  it("the payment given as another act: the witness reads refused, the read asks no page and holds at its position, proving no absence", async () => {
    const m = mirror();
    const a = await read(m.reader, { others: [{ transaction: F.payment }] });
    expect(m.asked).toEqual([]);
    expect(a).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { at: F.after },
      foreign: [
        {
          transaction: F.payment,
          position: ENTRY.consensus_timestamp,
          signer: F.buyer,
          moved: [{ asset: F.token, amount: "1", to: F.payee, transaction: F.payment, place: `${F.token}/${F.payee}` }],
          reason: "given",
        },
      ],
    });
  });
});
