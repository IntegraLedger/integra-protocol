// An Algorand Indexer whose account pages leave out an act that landed cannot hide it where the reference states a
// position: the read then reads no listing, and walks algod's blocks from the position, each held to its transaction
// commitment, so the act is read in its block (the profile x402-exact-algorand-note.md, rules 15 and 16; read-status
// rule 25). In lcp 0.8.0 the search was the payer's pages, read whole through a listing that proves no absence: where
// the pages left the payment out, the read answered `pending`, `absence-unproven`, at every read, for a payment that
// landed and is final; and before that, `failed`, `instrument-unused`. Replays fixtures/avm-search-testnet.json, the
// recorded TestNet Indexer's answers, and vectors/algorand-blocks.json, algod's recorded blocks: the one payment,
// OBNAVMFO…, confirmed in round 70043020 with last valid round 70043316; the lookup answers no transaction, past that
// round. Each case asserts that the read asked for none of the payer's pages. So does a retry of the payment's: a
// payment presented under an id that never landed, the payer's act carrying H to the payee landed under another id
// (read-status rule 7).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fromLcpString } from "../src/core.js";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmPage, type AvmReader, type AvmRef } from "../src/avm.js";
import { positionAt, testnetAnswer } from "./avm-blocks.js";

interface Call<T = unknown> {
  request: string;
  answer: T;
}
interface Indexed {
  id?: string;
  "confirmed-round": number;
  "first-valid"?: number;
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
  async head() {
    return 70043316n;
  },
  async block(round) {
    return testnetAnswer(round) ?? null;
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
  firstValid: String(LANDED["first-valid"]),
  lastValid: String(LANDED["last-valid"]),
  h: H,
  sender: LANDED.sender,
  signer: LANDED["auth-addr"] ?? LANDED.sender,
  payee: LANDED["asset-transfer-transaction"]!.receiver,
  // The position the option states, as issued: the round the recording read from, and its block's hash.
  position: positionAt(BigInt(F.after), F.network),
};
const QUERY = { act: "payment" as const, finality: "final" as const };
const LOOKUP_ROUND = BigInt(LOOKUP["current-round"]);
const isPayment = (t: AvmPage["transactions"][number]) => "id" in t && t.id === F.payment;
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

it("control: the payment its lookup does not answer is found by the walk and settled", async () => {
  const a = await avmStatus(REF, notFound(whole, F.payment), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, position: "70043020", presented: "yes" });
});

const OMITTING: [string, (p: AvmPage) => AvmPage][] = [
  ["the page that holds the payment answers without it", (p) => ({ ...p, transactions: p.transactions.filter((t) => !isPayment(t)) })],
  ["the paging ends at the payment's page, answered empty with no token", (p) => ({ currentRound: p.currentRound, transactions: [] })],
  [
    "the payment is listed without its note",
    (p) => ({ ...p, transactions: p.transactions.map((t) => (isPayment(t) ? { ...(t as AvmIndexed), note: new Uint8Array() } : t)) }),
  ],
];

it.each(OMITTING)("the lookup answers no transaction and %s: the walk reads the payment in its block, settled", async (_how, f) => {
  const reader = changing(notFound(whole, F.payment), f);
  const a = await avmStatus(REF, reader, QUERY);
  expect(reader.served()).toBe(0);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, position: "70043020", presented: "yes" });
});

it("the lookup answers no transaction and the listing answers empty, at the recorded round: the walk reads the payment, settled", async () => {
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
  expect(pages).toBe(0);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "yes" });
});

// A payment presented under an id that never landed, the lookup answering so honestly; the payer's act carrying H to
// the payee landed as OBNAVMFO…, which the walk reads in its block, and which no lookup by the id presented reaches.
const PRESENTED = "A".repeat(51) + "Q";
const RETRY: AvmRef = { ...REF, txid: PRESENTED };

it("a retry under another id, listed: settled on it, presented no", async () => {
  const a = await avmStatus(RETRY, notFound(whole, PRESENTED), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "no" });
});

it("a retry under another id that the page holding it answers without: the walk reads it, settled on it, presented no", async () => {
  const reader = changing(notFound(whole, PRESENTED), (p) => ({ ...p, transactions: p.transactions.filter((t) => !isPayment(t)) }));
  const a = await avmStatus(RETRY, reader, QUERY);
  expect(reader.served()).toBe(0);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, position: "70043020", presented: "no" });
});
