// An Algorand payment whose id the Indexer's lookup does not find before its last valid round, and whose account pages
// leave it out, is never answered `instrument-live` (the profile x402-exact-algorand-note.md, rules 14 to 16;
// read-status rules 22 and 25). The read once answered `instrument-live` from the lookup alone, making no search, so a
// payment that landed and is final read as one that can still land; lcp 0.8.0 then searched the payer's pages, which
// prove no absence, and answered `pending`, `absence-unproven`. Where the reference states a position, the read now
// walks algod's blocks, which hold the payment whatever the Indexer answers, and reads no page. Replays
// fixtures/avm-search-testnet.json, the recorded TestNet Indexer's answers, and vectors/algorand-blocks.json, algod's
// recorded blocks: the one payment, OBNAVMFO…, confirmed in round 70043020 with last valid round 70043316; here the
// lookup answers no transaction at that last valid round, not past it, and the page that holds the payment answers
// without it. The test asserts that the read asked the Indexer for none of the payer's pages.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fromLcpString } from "../src/core.js";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmPage, type AvmReader, type AvmRef } from "../src/avm.js";
import { positionAt, testnetAnswer } from "./avm-blocks.js";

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
  firstValid: String(LANDED["first-valid"]),
  lastValid: LAST_VALID.toString(),
  h: H,
  sender: LANDED.sender,
  signer: LANDED["auth-addr"] ?? LANDED.sender,
  payee: LANDED["asset-transfer-transaction"]!.receiver,
  // The position the option states, as issued: the round the recording read from, and its block's hash.
  position: positionAt(BigInt(F.after), F.network),
};
const QUERY = { act: "payment" as const, finality: "final" as const };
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
    // algod at the payment's last valid round, holding every block to it.
    async head() {
      return LAST_VALID;
    },
    async block(round) {
      return round > LAST_VALID ? null : (testnetAnswer(round) ?? null);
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

it("control: the lookup answers no transaction before the last valid round, and the walk finds the payment: settled", async () => {
  const asked: string[] = [];
  const served: string[] = [];
  const a = await avmStatus(REF, reader(false, asked, served), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, presented: "yes" });
  expect(asked).toEqual([]);
});

it("the lookup answers no transaction before the last valid round, and the page holding the payment leaves it out: the walk reads it, settled, never instrument-live", async () => {
  const asked: string[] = [];
  const served: string[] = [];
  const a = await avmStatus(REF, reader(true, asked, served), QUERY);
  expect(show(a)).toMatchObject({ state: "settled", transaction: F.payment, position: "70043020", presented: "yes", foreign: [] });
  expect([asked, served]).toEqual([[], []]);
});
