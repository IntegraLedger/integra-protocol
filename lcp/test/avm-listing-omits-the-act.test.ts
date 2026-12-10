// An Algorand search read whole through an Indexer whose account pages leave out an act that landed answers `pending`,
// `absence-unproven`, never `failed` (the profile x402-exact-algorand-note.md, rules 14 and 16; read-status rules 24
// and 25). Replays fixtures/avm-search-testnet.json, the recorded TestNet Indexer's answers, through the reader of
// avm-search-testnet.test.ts. Its one payment, OBNAVMFO…, confirmed in round 70043020 with last valid round 70043316;
// the recorded lookup answers `current-round` 70046693, past it, so where the lookup answers no transaction the value
// reads lapsed and the search for H decides. The search answered `failed`, `instrument-unused`, for that payment, which
// landed and is final, wherever the pages left it out: the page holding it answered without it, the paging ended before
// it, the listing answered empty, or the payment listed without its note. So did a retry of the payment's: a payment
// presented under an id that never landed, the payer's act carrying H to the payee landed under another id, which
// only the account pages reach (read-status rule 7), the pages leaving it out. Each case asserts that the reader
// served the pages that left the act out.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fromLcpString } from "../src/core.js";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmPage, type AvmReader, type AvmRef } from "../src/avm.js";

interface Call<T = unknown> {
  request: string;
  answer: T;
}
interface Indexed {
  id?: string;
  "confirmed-round": number;
  "last-valid"?: number;
  "tx-type": string;
  sender: string;
  "auth-addr"?: string;
  signature?: Partial<Record<"sig" | "multisig" | "logicsig" | "pqsig", unknown>>;
  note?: string;
  "asset-transfer-transaction"?: { "asset-id": number; receiver: string; amount: number; "close-to"?: string; "close-amount"?: number; sender?: string };
  "inner-txns"?: Indexed[];
}
interface Page {
  "current-round": number;
  "next-token"?: string;
  transactions: Indexed[];
}
const F = JSON.parse(readFileSync(new URL("./fixtures/avm-search-testnet.json", import.meta.url), "utf8")) as {
  network: AlgorandNetwork;
  payer: string;
  payment: string;
  after: string;
  limit: number;
  calls: Call[];
};

function answer<T>(request: string): T {
  const c = F.calls.find((x) => x.request === request);
  if (c === undefined) throw new Error(`no recorded answer: ${request}`);
  return c.answer as T;
}

/** A transaction in the form the read takes; an inner one carries its root's id. */
function indexed(t: Indexed, root?: string): AvmIndexed {
  const id = root ?? t.id!;
  const s = t.signature ?? {};
  const x = t["asset-transfer-transaction"];
  return {
    id,
    confirmedRound: BigInt(t["confirmed-round"]),
    type: t["tx-type"],
    sender: t.sender,
    authAddr: t["auth-addr"] ?? null,
    signature: (["sig", "multisig", "logicsig", "pqsig"] as const).find((k) => s[k] !== undefined) ?? "none",
    note: new Uint8Array(Buffer.from(t.note ?? "", "base64")),
    transfer:
      x === undefined
        ? null
        : {
            assetId: BigInt(x["asset-id"]),
            receiver: x.receiver,
            amount: BigInt(x.amount),
            closeTo: x["close-to"] ?? null,
            closeAmount: BigInt(x["close-amount"] ?? 0),
            assetSender: x.sender ?? null,
          },
    inner: (t["inner-txns"] ?? []).map((i) => indexed(i, id)),
  };
}

/** The reader over the recorded answers alone. */
const whole: AvmReader = {
  network: F.network,
  async transaction(txid) {
    const a = answer<Page>(`/v2/transactions?txid=${txid}`);
    return { currentRound: BigInt(a["current-round"]), found: a.transactions.length === 0 ? null : indexed(a.transactions[0]!) };
  },
  async header(round) {
    return answer<{ round: number }>(`/v2/blocks/${round}?header-only=true`).round === Number(round);
  },
  async accountPage(account, q) {
    const p = new URLSearchParams({ "min-round": String(q.minRound) });
    if (q.maxRound !== undefined) p.set("max-round", String(q.maxRound));
    if (q.next !== undefined) p.set("next", q.next);
    p.set("limit", String(F.limit));
    const a = answer<Page>(`/v2/accounts/${account}/transactions?${p}`);
    return {
      currentRound: BigInt(a["current-round"]),
      transactions: a.transactions.map((t) => indexed(t)),
      ...(a["next-token"] === undefined ? {} : { next: a["next-token"] }),
    };
  },
};

const LOOKUP = answer<Page>(`/v2/transactions?txid=${F.payment}`);
const LANDED = LOOKUP.transactions[0]!;
const H = fromLcpString(Buffer.from(LANDED.note!, "base64").toString("latin1"));
if (H === null) throw new Error("the payment's note is not an LCP string");
const REF: AvmRef = {
  network: F.network,
  txid: LANDED.id!,
  lastValid: String(LANDED["last-valid"]),
  h: H,
  sender: LANDED.sender,
  signer: LANDED["auth-addr"] ?? LANDED.sender,
  payee: LANDED["asset-transfer-transaction"]!.receiver,
};
const QUERY = { act: "payment" as const, finality: "final" as const, after: BigInt(F.after) };
const LOOKUP_ROUND = BigInt(LOOKUP["current-round"]);
const PAGES = F.calls.filter((c) => c.request.startsWith(`/v2/accounts/${F.payer}/transactions?`)) as Call<Page>[];
/** The round the recorded search is read through: its one sub-range's top, the first page's `current-round`. */
const TOP = String(PAGES[0]!.answer["current-round"]);
const isPayment = (t: AvmPage["transactions"][number]) => "id" in t && t.id === F.payment;
const unproven = { state: "pending", reason: "absence-unproven", search: { through: TOP }, foreign: [] };
const show = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

/** `r` with the lookup of `txid` answering no transaction, at the recorded lookup's round, past the last valid round. */
const notFound = (r: AvmReader, txid: string): AvmReader => ({
  ...r,
  async transaction(id) {
    return id === txid ? { currentRound: LOOKUP_ROUND, found: null } : r.transaction(id);
  },
});
/** `r` with each page that holds the payment answered as `f` gives it; `served` counts those pages. */
function changing(r: AvmReader, f: (p: AvmPage) => AvmPage): AvmReader & { served: () => number } {
  let served = 0;
  return {
    ...r,
    async accountPage(account, q) {
      const p = await r.accountPage(account, q);
      if (!p.transactions.some(isPayment)) return p;
      served++;
      return f(p);
    },
    served: () => served,
  };
}

it("control: through the recorded pages, the payment its lookup does not answer is found by the search and settled", async () => {
  const a = await avmStatus(REF, notFound(whole, F.payment), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "yes" });
});

const OMITTING: [string, (p: AvmPage) => AvmPage][] = [
  ["the page that holds the payment answers without it", (p) => ({ ...p, transactions: p.transactions.filter((t) => !isPayment(t)) })],
  ["the paging ends at the payment's page, answered empty with no token", (p) => ({ currentRound: p.currentRound, transactions: [] })],
  [
    "the payment is listed without its note",
    (p) => ({ ...p, transactions: p.transactions.map((t) => (isPayment(t) ? { ...(t as AvmIndexed), note: new Uint8Array() } : t)) }),
  ],
];

it.each(OMITTING)("the lookup answers no transaction and %s: absence-unproven, never instrument-unused", async (_how, f) => {
  const reader = changing(notFound(whole, F.payment), f);
  const a = await avmStatus(REF, reader, QUERY);
  expect(reader.served()).toBe(1);
  expect(show(a)).toEqual(unproven);
});

it("the lookup answers no transaction and the listing answers empty, at the recorded round: absence-unproven, never instrument-unused", async () => {
  let pages = 0;
  const reader: AvmReader = {
    ...notFound(whole, F.payment),
    async accountPage(account, q) {
      const p = await whole.accountPage(account, q);
      pages++;
      return { currentRound: p.currentRound, transactions: [] };
    },
  };
  const a = await avmStatus(REF, reader, QUERY);
  expect(pages).toBe(1);
  expect(show(a)).toEqual(unproven);
});

// A payment presented under an id that never landed, the lookup answering so honestly; the payer's act carrying H to
// the payee landed as OBNAVMFO…, which only the account pages reach.
const PRESENTED = "A".repeat(51) + "Q";
const RETRY: AvmRef = { ...REF, txid: PRESENTED };

it("a retry under another id, listed: settled on it, presented no", async () => {
  const a = await avmStatus(RETRY, notFound(whole, PRESENTED), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "no" });
});

it("a retry under another id that the page holding it answers without: absence-unproven, never instrument-unused", async () => {
  const reader = changing(notFound(whole, PRESENTED), (p) => ({ ...p, transactions: p.transactions.filter((t) => !isPayment(t)) }));
  const a = await avmStatus(RETRY, reader, QUERY);
  expect(reader.served()).toBe(1);
  expect(show(a)).toEqual(unproven);
});
