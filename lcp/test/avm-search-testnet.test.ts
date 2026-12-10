// Replays fixtures/avm-search-testnet.json: the public Algorand TestNet Indexer's and algod's answers to the calls the
// Algorand search for H makes, and to those that show what a search read whole rests on. The search pages the payer's
// `/v2/accounts/{snd}/transactions` newest first, in sub-ranges topped by the Indexer's `current-round`, from one past
// the round whose header the Indexer answered. Read whole, it holds every act of the payer's that carries H only where
// the Indexer holds every transaction of the payer's in the rounds after that header, and pages them as the profile's
// rule 15 reads them: by the `next` token, at or past the sub-range's top, to the page that holds none, a short page
// not being its end. The recording shows each: the payer's pages; algod's header of the position, which is the one the
// Indexer answered; algod's blocks for 71 rounds after it, whose every transaction that names the payer is on those
// pages under algod's own id; and an account that only inner transactions name, whose pages each hold one root, under
// a `limit` of 3, and a token, before the page that holds none. That shows how this Indexer pages, and that it held
// those rounds whole when it answered; it shows no witness that every answer is whole, so the search proves no absence
// (the profile's rule 16). A landed payment whose note is its H is read twice through `avmStatus`: by its id, as the
// act asked about, and given by the caller as another act under that H, which sends the read through the search, read
// whole and finding no other act, so it answers `pending`, `absence-unproven`, where the ledger would give `failed`,
// `instrument-consumed`, naming the payment as a foreign item, `given` (read-status rules 14, 21 and 24). The reader
// answers as `AvmReader` documents from the recorded answers alone, refusing a request not recorded, and the last case
// checks that every recorded request of the read was asked.
import { readFileSync } from "node:fs";
import { getApplicationAddress } from "algosdk";
import { expect, it } from "vitest";
import { fromLcpString } from "../src/core.js";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmReader, type AvmRef } from "../src/avm.js";

interface Call<T = unknown> {
  request: string;
  answer: T;
}
/** A transaction as the Indexer answers it, in the members the test reads. */
interface Indexed {
  id?: string;
  "confirmed-round": number;
  "intra-round-offset"?: number;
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
/** The Indexer's header-only block. */
interface Header {
  round: number;
  seed: string;
  timestamp: number;
  "txn-counter": number;
  "genesis-hash": string;
  "previous-block-hash-512": string;
  "transactions-root-sha256": string;
}
/** The members of algod's block, `format=json`, that name an account. */
const NAMED = ["snd", "rcv", "close", "arcv", "aclose", "asnd", "fadd"] as const;
interface BlockTxn {
  txn: { type: string } & Partial<Record<(typeof NAMED)[number], string>>;
  dt?: { itx: BlockTxn[] };
}
interface AlgodBlock {
  rnd: number;
  tc: number;
  ts?: number;
  seed?: string;
  gh?: string;
  prev512?: string;
  txn256?: string;
  txns?: BlockTxn[];
}

const F = JSON.parse(readFileSync(new URL("./fixtures/avm-search-testnet.json", import.meta.url), "utf8")) as {
  servers: { indexer: Call<{ round: number; version: string }>; algod: Call<{ genesis_hash_b64: string }> };
  network: AlgorandNetwork;
  payer: string;
  payment: string;
  after: string;
  limit: number;
  window: [string, string];
  calls: Call[];
  algod: Call<{ block: AlgodBlock } | { blockTxids: string[] }>[];
  short: { account: string; application: number; limit: number; calls: Call<Page>[] };
};

const asked = new Set<number>();
const log: string[] = [];
/** The Indexer's recorded answer to a request of the read. */
function answer<T>(request: string): T {
  const at = F.calls.findIndex((c) => c.request === request);
  if (at === -1) throw new Error(`no recorded answer: ${request}`);
  asked.add(at);
  log.push(request);
  return F.calls[at]!.answer as T;
}
/** algod's recorded answer. */
function algod<T>(request: string): T {
  const c = F.algod.find((x) => x.request === request);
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

const reader: AvmReader = {
  network: F.network,
  async transaction(txid) {
    const a = answer<Page>(`/v2/transactions?txid=${txid}`);
    return { currentRound: BigInt(a["current-round"]), found: a.transactions.length === 0 ? null : indexed(a.transactions[0]!) };
  },
  async header(round) {
    return answer<Header>(`/v2/blocks/${round}?header-only=true`).round === Number(round);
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

// The reference, built from the landed payment as the Indexer answers it: the payee is the account its `arcv` names.
const LOOKUP = F.calls.find((c) => c.request === `/v2/transactions?txid=${F.payment}`)!.answer as Page;
const LANDED = LOOKUP.transactions[0]!;
const TRANSFER = LANDED["asset-transfer-transaction"]!;
const H = fromLcpString(Buffer.from(LANDED.note!, "base64").toString("latin1"));
if (H === null) throw new Error("the payment's note is not an LCP string");
const REF: AvmRef = {
  network: F.network,
  txid: LANDED.id!,
  lastValid: String(LANDED["last-valid"]),
  h: H,
  sender: LANDED.sender,
  signer: LANDED["auth-addr"] ?? LANDED.sender,
  payee: TRANSFER.receiver,
};
const AFTER = BigInt(F.after);
const MOVED = [{ asset: String(TRANSFER["asset-id"]), amount: String(TRANSFER.amount), to: TRANSFER.receiver, transaction: F.payment, place: "arcv" }];
const PAGES = F.calls.filter((c) => c.request.startsWith(`/v2/accounts/${F.payer}/transactions?`)) as Call<Page>[];
const TOP = BigInt(PAGES[0]!.answer["current-round"]);
/** The parameters of a recorded request. */
const query = (request: string) => new URLSearchParams(request.split("?")[1]);

it("the network is the recorded genesis hash's, and the payment is the payer's key-signed transfer whose note is H", () => {
  const hash = F.servers.algod.answer.genesis_hash_b64.replaceAll("+", "-").replaceAll("/", "_");
  expect(F.network).toBe(`algorand:${hash.slice(0, 32)}`);
  expect(LANDED).toMatchObject({ id: F.payment, sender: F.payer, "tx-type": "axfer", signature: { sig: expect.any(String) } });
  expect(LANDED["auth-addr"]).toBeUndefined();
  expect(BigInt(LANDED["confirmed-round"])).toBeGreaterThan(AFTER);
});

it("read by its id, the payment is the act asked about: settled, presented yes, with no search", async () => {
  log.length = 0;
  const a = await avmStatus(REF, reader, { act: "payment", finality: "final", after: AFTER });
  expect(a).toEqual({
    state: "settled",
    transaction: F.payment,
    position: BigInt(LANDED["confirmed-round"]),
    finality: "final",
    moved: MOVED,
    signer: F.payer,
    authority: "sig",
    presented: "yes",
    foreign: [],
  });
  expect(log).toEqual([`/v2/transactions?txid=${F.payment}`]);
});

it("given as another act under its H, the payment sends the read through the search, read whole past the lookup's round", async () => {
  log.length = 0;
  const a = await avmStatus(REF, reader, { act: "payment", finality: "final", after: AFTER, others: [{ transaction: F.payment }] });
  // The search read the pages to the one that holds none, and its sub-range's top is at or past the lookup's round, so
  // it is read whole, to that top, and found no act asked about, the id consumed by the payment the caller gave. The
  // pages are the Indexer's listing, which proves no absence (the profile's rule 16): `pending`, `absence-unproven`,
  // the payment named as a foreign item, `given`, since no `instrument-consumed` answer names it.
  expect(TOP).toBeGreaterThanOrEqual(BigInt(LOOKUP["current-round"]));
  expect(a).toEqual({
    state: "pending",
    reason: "absence-unproven",
    search: { through: TOP },
    foreign: [
      {
        transaction: F.payment,
        position: BigInt(LANDED["confirmed-round"]),
        moved: MOVED,
        signer: F.payer,
        authority: "sig",
        reason: "given",
      },
    ],
  });
  expect(log).toEqual([`/v2/transactions?txid=${F.payment}`, `/v2/blocks/${F.after}?header-only=true`, ...PAGES.map((p) => p.request)]);
});

it("the Indexer pages the payer's transactions as the read reads them: newest first, by the token, at or past the top, to the page that holds none", () => {
  expect([...query(PAGES[0]!.request).keys()]).toEqual(["min-round", "limit"]);
  expect(query(PAGES[0]!.request).get("min-round")).toBe(String(AFTER + 1n));
  PAGES.slice(1).forEach((p, i) => {
    const q = query(p.request);
    expect([...q.keys()]).toEqual(["min-round", "max-round", "next", "limit"]);
    expect(q.get("max-round")).toBe(String(TOP));
    expect(q.get("next")).toBe(PAGES[i]!.answer["next-token"]);
    expect(BigInt(p.answer["current-round"])).toBeGreaterThanOrEqual(TOP);
  });
  for (const p of PAGES.slice(0, -1)) {
    expect(p.answer.transactions.length).toBeGreaterThan(0);
    expect(p.answer.transactions.length).toBeLessThanOrEqual(F.limit);
    expect(p.answer["next-token"]).toBeTypeOf("string");
  }
  const last = PAGES.at(-1)!.answer;
  expect(last.transactions).toEqual([]);
  expect(last["next-token"]).toBeUndefined();
  // A page of the limit, then a short one with a token, which the read does not take as the end.
  expect(PAGES.map((p) => p.answer.transactions.length)).toEqual([F.limit, 1, 0]);
  const order = PAGES.flatMap((p) => p.answer.transactions).map((t) => [t["confirmed-round"], t["intra-round-offset"]!] as const);
  order.slice(1).forEach(([r, o], i) => expect(r < order[i]![0] || (r === order[i]![0] && o < order[i]![1])).toBe(true));
  expect(new Set(PAGES.flatMap((p) => p.answer.transactions.map((t) => t.id))).size).toBe(order.length);
});

it("the header the Indexer answered at the position is algod's header of that round", () => {
  const i = F.calls.find((c) => c.request === `/v2/blocks/${F.after}?header-only=true`)!.answer as Header;
  const a = algod<{ block: AlgodBlock }>(`/v2/blocks/${F.after}?header-only=true`).block;
  expect(i.round).toBe(Number(F.after));
  expect(a.rnd).toBe(i.round);
  expect(a.seed).toBe(i.seed);
  expect(a.ts).toBe(i.timestamp);
  expect(a.tc).toBe(i["txn-counter"]);
  expect(a.gh).toBe(i["genesis-hash"]);
  expect(a.prev512).toBe(i["previous-block-hash-512"]);
  expect(a.txn256).toBe(i["transactions-root-sha256"]);
});

it("in each round after the header, every transaction of algod's block that names the payer is on the payer's pages, under algod's id", () => {
  const [from, to] = F.window.map(Number) as [number, number];
  expect(from).toBe(Number(F.after) + 1);
  const named = (t: BlockTxn): boolean => NAMED.some((k) => t.txn[k] === F.payer) || (t.dt?.itx ?? []).some(named);
  const counted = (t: BlockTxn): number => 1 + (t.dt?.itx ?? []).reduce((n, i) => n + counted(i), 0);
  let tc = algod<{ block: AlgodBlock }>(`/v2/blocks/${F.after}?header-only=true`).block.tc;
  const inBlocks: string[] = [];
  for (let r = from; r <= to; r++) {
    const b = algod<{ block: AlgodBlock }>(`/v2/blocks/${r}?format=json`).block;
    const ids = algod<{ blockTxids: string[] }>(`/v2/blocks/${r}/txids`).blockTxids;
    const txns = b.txns ?? [];
    expect(b.rnd).toBe(r);
    expect(ids).toHaveLength(txns.length);
    // The block holds every transaction the chain counted in the round, inner ones included.
    expect(b.tc - tc).toBe(txns.reduce((n, t) => n + counted(t), 0));
    tc = b.tc;
    txns.forEach((t, k) => {
      if (named(t)) inBlocks.push(`${r} ${ids[k]}`);
    });
  }
  const onPages = PAGES.flatMap((p) => p.answer.transactions)
    .filter((t) => t["confirmed-round"] <= to)
    .map((t) => `${t["confirmed-round"]} ${t.id}`);
  expect(inBlocks).toContain(`${LANDED["confirmed-round"]} ${F.payment}`);
  expect(inBlocks.sort()).toEqual(onPages.sort());
});

it("a short page is not the end: each page of an account that only inner transactions name holds one root, under the limit, and a token", () => {
  const S = F.short;
  expect(getApplicationAddress(BigInt(S.application)).toString()).toBe(S.account);
  const pages = S.calls.map((c) => c.answer);
  S.calls.slice(1).forEach((c, i) => expect(query(c.request).get("next")).toBe(pages[i]!["next-token"]));
  for (const c of S.calls) expect(query(c.request).get("limit")).toBe(String(S.limit));
  for (const p of pages.slice(0, -1)) {
    expect(p.transactions).toHaveLength(1);
    expect(p.transactions.length).toBeLessThan(S.limit);
    expect(p["next-token"]).toBeTypeOf("string");
    // The account is named by none of the root's own members, and by two or more of its inner transactions.
    const root = p.transactions[0]!;
    expect(root.sender).not.toBe(S.account);
    expect((root["inner-txns"] ?? []).filter((i) => i.sender === S.account).length).toBeGreaterThanOrEqual(2);
  }
  expect(pages.length).toBeGreaterThan(2);
  expect(pages.at(-1)!.transactions).toEqual([]);
  expect(pages.at(-1)!["next-token"]).toBeUndefined();
  const rounds = pages.flatMap((p) => p.transactions.map((t) => t["confirmed-round"]));
  rounds.slice(1).forEach((r, i) => expect(r).toBeLessThan(rounds[i]!));
});

it("every recorded request of the read was asked", () => {
  expect([...asked].sort((a, b) => a - b)).toEqual(F.calls.map((_, i) => i));
});
