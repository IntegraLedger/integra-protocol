// An Algorand payment whose id the Indexer's lookup does not find before its last valid round, and whose account pages
// leave it out, is never answered `instrument-live` (the profile x402-exact-algorand-note.md, rules 14 and 16;
// read-status rules 22 and 25). No read shows the id's state: an id not found is counted unconsumed only by that lookup
// and by the search for H, which an Indexer that left the payment out answers alike, and which prove no absence. The
// read answered `instrument-live` from the lookup alone, making no search, so a payment that landed and is final read as
// one that can still land. Replays fixtures/avm-search-testnet.json, the recorded TestNet Indexer's answers: its one
// payment, OBNAVMFO…, confirmed in round 70043020 with last valid round 70043316; here the lookup answers no
// transaction at that last valid round, not past it, and the page that holds the payment answers without it. The test
// asserts that the read asked the Indexer for the payer's pages, and that the page holding the payment was served.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fromLcpString } from "../src/core.js";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmPage, type AvmReader, type AvmRef } from "../src/avm.js";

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
  calls: { request: string; answer: unknown }[];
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

const LOOKUP = answer<Page>(`/v2/transactions?txid=${F.payment}`);
const LANDED = LOOKUP.transactions[0]!;
const LAST_VALID = BigInt(LANDED["last-valid"]!);
const H = fromLcpString(Buffer.from(LANDED.note!, "base64").toString("latin1"));
if (H === null) throw new Error("the payment's note is not an LCP string");
const REF: AvmRef = {
  network: F.network,
  txid: LANDED.id!,
  lastValid: LAST_VALID.toString(),
  h: H,
  sender: LANDED.sender,
  signer: LANDED["auth-addr"] ?? LANDED.sender,
  payee: LANDED["asset-transfer-transaction"]!.receiver,
};
const QUERY = { act: "payment" as const, finality: "final" as const, after: BigInt(F.after) };
const isPayment = (t: AvmPage["transactions"][number]) => "id" in t && t.id === F.payment;
const show = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

/**
 * The recorded Indexer, its lookup of the payment answering no transaction at the payment's last valid round, and the
 * page that holds the payment answered without it where `omit` is set; `asked` records each page asked, and `served`
 * each page that held the payment.
 */
function reader(omit: boolean, asked: string[], served: string[]): AvmReader {
  return {
    network: F.network,
    async transaction(txid) {
      if (txid === F.payment) return { currentRound: LAST_VALID, found: null };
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
      asked.push(`${account} ${p}`);
      const a = answer<Page>(`/v2/accounts/${account}/transactions?${p}`);
      const page: AvmPage = {
        currentRound: BigInt(a["current-round"]),
        transactions: a.transactions.map((t) => indexed(t)),
        ...(a["next-token"] === undefined ? {} : { next: a["next-token"] }),
      };
      if (!page.transactions.some(isPayment)) return page;
      served.push(`${account} ${p}`);
      return omit ? { ...page, transactions: page.transactions.filter((t) => !isPayment(t)) } : page;
    },
  };
}

it("control: the lookup answers no transaction before the last valid round, and the search finds the payment: settled", async () => {
  const asked: string[] = [];
  const served: string[] = [];
  const a = await avmStatus(REF, reader(false, asked, served), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "yes" });
  expect(served).toHaveLength(1);
});

it("the lookup answers no transaction before the last valid round, and the page holding the payment leaves it out: absence-unproven, never instrument-live", async () => {
  const asked: string[] = [];
  const served: string[] = [];
  const a = await avmStatus(REF, reader(true, asked, served), QUERY);
  expect(show(a).reason).not.toBe("instrument-live");
  expect(show(a)).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [] });
  // The read asked for the payer's pages from one past the position given, and the page holding the payment left it out.
  expect(asked.length).toBeGreaterThan(0);
  expect(asked[0]).toContain(`${F.payer} min-round=${BigInt(F.after) + 1n}`);
  expect(served).toHaveLength(1);
});
