// x402-exact-hedera.md, rules 11, 13 and 14, and read-status rules 4, 19, 22, 24 and 25: a read whose reference states a
// position at issue, a mirror block, takes that block's end as its start and walks the Mirror Node's blocks from the
// block after the one that ends at or before the earlier of the start and the valid start, to the end of the block
// before the newest, each block's listing held to its `count`; that walk proves absence,
// so a payment that never landed reads `failed`, and one whose id is still valid `instrument-live`. Through the listing
// of the payer's transactions, the search before it, such a payment read `pending`, `absence-unproven`, at every read.
//
// The mirror is fixtures/hedera-walk.json.gz, three public mirrors' recorded answers: on testnet, V1, the token payment
// 0.0.11505931-1794955079-000000000 (blocks 43,220,787 to 43,220,851, 1,868 transactions); on mainnet, V2, the failed
// transfer 0.0.9756569-1764529305-829229868 (blocks 87,908,935 to 87,908,999, 651 transactions), whose entries under
// the id are those recorded in fixtures/hedera-mainnet-empty-windows.json; on previewnet, V3, the blocks 8,015 to 8,026
// across the cutover from record files to block streams (81 transactions). Each read is answered as the mirror answers
// it, from the recorded blocks and transactions: a block page lists the recorded blocks it asks for, a transaction page
// the recorded transactions in its range, oldest first, 100 a page, with a next link where more are left; the lookup by
// id the recorded entries, and the mirror's 404 for any other id. The newest block is the last recorded one unless a
// case names another, a block the recording holds: a view whose newest block it is. The mirror also answers the reads
// of the listing search, so that each case runs as well where the read takes no walk.
//
// The controls edit one member of a recorded answer or of a reference. B, the base of those about the lapse, is V1's
// reference with another transaction id, one nanosecond later, under which the mirror holds nothing, and another hash:
// no one-member edit of V1 gives an id that never landed with no act carrying H, the payment being the act under any
// other id. A walk longer than one call's reads is read on by the next call, from the search position the call before
// answered (`walk`), until the answer is not `pending`, `search-incomplete`. Each reference states as its position a
// recorded block, by its number and the hash the mirror wrote for it: the block that ends at or before the position a
// read was given before the position rode in the offer, the valid start where it was given that.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { hederaStatus, type HederaCursor, type HederaReader, type HederaRef, type HederaStatus, type MirrorBlock, type MirrorEntry } from "../src/hedera.js";
import { chargeLcpHedera } from "../src/mpp.js";

interface Call {
  request: string;
  status: number;
  headers: { date: string; "x-cluster-id": string };
  answer: Record<string, unknown>;
}
type Net = "testnet" | "mainnet" | "previewnet";
const F = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/hedera-walk.json.gz", import.meta.url))).toString("utf8")) as Record<Net, { base: string; calls: Call[] }> & {
  description: string;
};
const W8 = JSON.parse(readFileSync(new URL("./fixtures/hedera-witness-testnet.json", import.meta.url), "utf8"));
const EMPTY_WINDOWS = JSON.parse(readFileSync(new URL("./fixtures/hedera-mainnet-empty-windows.json", import.meta.url), "utf8"));

const key = (t: string): bigint => {
  const [s, n = "0"] = t.split(".");
  return BigInt(s!) * 1_000_000_000n + BigInt(n.padEnd(9, "0"));
};

/** The recorded blocks of a network, by number, and its recorded transactions, oldest first, each once. */
function recorded(net: Net): { blocks: MirrorBlock[]; listing: MirrorEntry[]; byId: Map<string, MirrorEntry[]> } {
  const blocks = new Map<number, MirrorBlock>();
  const listing = new Map<string, MirrorEntry>();
  const byId = new Map<string, MirrorEntry[]>();
  for (const c of F[net].calls) {
    if (c.request.startsWith("/api/v1/blocks?")) for (const b of c.answer["blocks"] as MirrorBlock[]) blocks.set(b.number, b);
    else if (c.request.startsWith("/api/v1/transactions?")) for (const e of c.answer["transactions"] as MirrorEntry[]) listing.set(e.consensus_timestamp, e);
    else if (c.request.startsWith("/api/v1/transactions/")) byId.set(c.request.slice("/api/v1/transactions/".length), c.answer["transactions"] as MirrorEntry[]);
  }
  return {
    blocks: [...blocks.values()].sort((a, b) => a.number - b.number),
    listing: [...listing.values()].sort((a, b) => (key(a.consensus_timestamp) < key(b.consensus_timestamp) ? -1 : 1)),
    byId,
  };
}

/** A mirror's holdings: its blocks, its transactions, its entries by id, and the block it answers as its newest. */
interface Holdings {
  network: HederaReader["network"];
  blocks: MirrorBlock[];
  listing: MirrorEntry[];
  byId: Map<string, MirrorEntry[]>;
  newest: MirrorBlock;
  /** The answer to the read of the block that ends at or before a time, where it is not the one the blocks give. */
  ending?: null;
}

/** Whether an entry names `account`: its transaction id's account, or a row of its transfers. */
const names = (e: MirrorEntry, account: string): boolean =>
  e.transaction_id!.startsWith(`${account}-`) ||
  [...(e.transfers ?? []), ...(e.token_transfers ?? []), ...(e.staking_reward_transfers ?? [])].some((r) => r.account === account);

/**
 * The mirror answering every read from `h`; `serves` says, before each read by its name, whether the mirror answers it
 * or rejects it, and every read answered is counted in `asked`.
 */
function mirrorOf(h: Holdings, serves: (read: string) => boolean = () => true): HederaReader & { asked: string[] } {
  const asked: string[] = [];
  const gate = (read: string): void => {
    if (!serves(read)) throw new Error("refused");
    asked.push(read);
  };
  const upTo = (t: string) => h.listing.filter((e) => key(e.consensus_timestamp) <= key(t));
  const page = (entries: MirrorEntry[], link: (last: string) => string) => ({
    transactions: entries.slice(0, 100),
    next: entries.length > 100 ? link(entries[99]!.consensus_timestamp) : null,
  });
  return {
    network: h.network,
    asked,
    async transactions(id) {
      gate("id");
      return h.byId.get(id) ?? null;
    },
    async newestBlock() {
      gate("newest block");
      return h.newest;
    },
    async blockEndingBy(t) {
      gate("block ending by");
      if (h.ending === null) return null;
      return h.blocks.filter((b) => key(b.timestamp.to) <= key(t)).at(-1) ?? null;
    },
    async blocks({ first, last }) {
      gate("blocks");
      return h.blocks.filter((b) => b.number >= first && b.number <= last).slice(0, 100);
    },
    async transactionsIn({ after, until }) {
      gate("transactions");
      const left = h.listing.filter((e) => key(e.consensus_timestamp) > key(after) && key(e.consensus_timestamp) <= key(until));
      return page(left, (last) => `/api/v1/transactions?timestamp=lte:${until}&timestamp=gt:${last}&order=asc&limit=100`);
    },
    // The reads of the listing search, which a read given no position makes.
    async oldest() {
      gate("oldest");
      return "archival";
    },
    async created(t) {
      gate("created");
      return upTo(t)
        .filter((e) => e.name === "CRYPTOCREATEACCOUNT" && e.result === "SUCCESS")
        .reverse()
        .slice(0, 100);
    },
    async newest(t) {
      gate("newest");
      return upTo(t).slice(-1);
    },
    async accountTransactions({ account, after, until, witness }) {
      gate("account page");
      const left = h.listing.filter(
        (e) => key(e.consensus_timestamp) > key(after) && key(e.consensus_timestamp) <= key(until) && (names(e, account) || names(e, witness)),
      );
      return page(left, (last) => `/api/v1/transactions?account.id=${account}&account.id=${witness}&timestamp=lte:${until}&timestamp=gt:${last}&order=asc&limit=100`);
    },
    // The read of the mirror's latest consensus timestamp, the newest block's end, which lcp 0.8.0's read made in the
    // newest block's place, so that the same cases run through it.
    ...({ latest: async () => (gate("newest block"), h.newest.timestamp.to) } as object),
  };
}

type Status = (ref: HederaRef, reader: HederaReader, query: object) => Promise<HederaStatus>;
const x402: Status = (ref, reader, query) => hederaStatus(ref, reader, query as never);
const mpp: Status = (ref, reader, query) => chargeLcpHedera.status(ref as never, reader, query as never);

/**
 * The calls of one read, each from the search position the one before answered, until an answer is not `pending`,
 * `search-incomplete` with a walk to read on, or answers the position it was given; each call's mirror is `mirror(i)`,
 * for the call's index.
 */
async function calls(status: Status, ref: HederaRef, mirror: (i: number) => HederaReader, query: object): Promise<HederaStatus[]> {
  const answers: HederaStatus[] = [];
  let search = (query as { search?: HederaCursor }).search;
  for (let i = 0; i < 64; i++) {
    const a = await status(ref, mirror(i), { ...query, ...(search === undefined ? {} : { search }) });
    answers.push(a);
    if (a.state !== "pending" || a.reason !== "search-incomplete" || a.search?.walk === undefined) break;
    if (JSON.stringify(a.search) === JSON.stringify(search)) break;
    search = a.search;
  }
  return answers;
}

// ── V1 and the controls on it ──────────────────────────────────────────────────────────────────────────────────────────

const T = recorded("testnet");
const PAYMENT = "0.0.11505931-1794955079-000000000";
/** The valid start of V1's payment, at whose block, 43,220,787, the end of which is before it, the walk starts. */
const AFTER = "1794955079.000000000";
const ASKED = { act: "payment", finality: "consensus" } as const;
const block = (n: number): MirrorBlock => T.blocks.find((b) => b.number === n)!;
/** A recorded block as the position at issue a reference states: its number, and its hash as the mirror wrote it. */
const stated = (b: MirrorBlock): Pick<HederaRef, "position"> => ({
  position: { number: BigInt(b.number), hash: (b as MirrorBlock & { hash: `0x${string}` }).hash },
});
/** The newest of `blocks` that ends at or before `t`. */
const endingBy = (blocks: readonly MirrorBlock[], t: string): MirrorBlock => blocks.filter((b) => key(b.timestamp.to) <= key(t)).at(-1)!;
const V1_REF: HederaRef = { ...W8.A.reference, ...stated(block(43220787)) };
const V1: Holdings = { network: "hedera:testnet", blocks: T.blocks, listing: T.listing, byId: T.byId, newest: block(43220851) };
/** B: V1's reference with another transaction id, a nanosecond later, under which the mirror holds nothing, and another hash. */
const B: HederaRef = {
  ...V1_REF,
  transactionId: "0.0.11505931-1794955079-000000001",
  validStart: "1794955079.000000001",
  expectMemo: "lcp:sha256:0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};
/** The head of a walk whose newest block is 43,220,851: the end of 43,220,850. */
const HEAD = "1794955206.960345752";
const ACT = T.listing.find((e) => e.transaction_id === PAYMENT)!;
const with_ = (h: Holdings, change: Partial<Holdings>): Holdings => ({ ...h, ...change });
const listingWith = (f: (e: MirrorEntry) => MirrorEntry | null): MirrorEntry[] => T.listing.flatMap((e) => f(e) ?? []);
/** The entries of a block of V1, by the block's range. */
const inBlock = (n: number) => T.listing.filter((e) => key(e.consensus_timestamp) >= key(block(n).timestamp.from) && key(e.consensus_timestamp) <= key(block(n).timestamp.to));
const NO_ID = new Map<string, MirrorEntry[]>();

describe("the recorded mirrors: every block's listing holds its count", () => {
  it("V1, V2 and V3: the listing over each run of blocks equals each block's count, the numbers consecutive", () => {
    for (const net of ["testnet", "mainnet", "previewnet"] as const) {
      const r = recorded(net);
      r.blocks.forEach((b, i) => i === 0 || expect(b.number, net).toBe(r.blocks[i - 1]!.number + 1));
      const walked = r.blocks.slice(net === "previewnet" ? 0 : 1);
      for (const b of walked) {
        const listed = r.listing.filter((e) => key(e.consensus_timestamp) >= key(b.timestamp.from) && key(e.consensus_timestamp) <= key(b.timestamp.to));
        expect(listed.length, `${net} ${b.number}`).toBe(b.count);
      }
      expect(walked.reduce((s, b) => s + b.count, 0), net).toBe(r.listing.length);
    }
    expect(new Set(F.testnet.calls.map((c) => c.headers["x-cluster-id"]))).toEqual(new Set(["4527bd0"]));
  });

  it("the block that ends at or before each start is the one recorded for it", () => {
    expect(block(43220787)).toEqual((F.testnet.calls[0]!.answer["blocks"] as MirrorBlock[])[0]);
    expect(F.testnet.calls[0]!.request).toBe(`/api/v1/blocks?timestamp=lte:${AFTER}&order=desc&limit=1`);
  });
});

describe("V1, testnet: the payment the walk finds", () => {
  it("V1: the lookup by id settles the payment, and no walk is read", async () => {
    const m = mirrorOf(V1);
    expect(await x402(V1_REF, m, ASKED)).toMatchObject({ state: "settled", transaction: PAYMENT, presented: "yes" });
    expect(m.asked).toEqual(["newest block", "id"]);
  });

  it("X0: the lookup answers the mirror's 404, and the walk meets the payment in block 43,220,794: settled, presented yes", async () => {
    expect(inBlock(43220794).map((e) => e.transaction_id)).toContain(PAYMENT);
    const answers = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, position: ACT.consensus_timestamp, presented: "yes", signer: "0.0.11505932" });
  });

  it("X1: another transaction id presented: the walk meets the buyer's payment carrying H under its own: settled, presented no", async () => {
    const ref = { ...V1_REF, transactionId: B.transactionId, validStart: B.validStart };
    const answers = await calls(x402, ref, () => mirrorOf(V1), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, presented: "no" });
  });

  // The walk starts after the block that ends at or before the earlier of the position and the valid start, since a body
  // under the id can land from its valid start: no test gave a position after the valid start. The act it meets there
  // decides first, wherever it lies (read-status rule 16): the read answered it `failed`, `before-position`.
  it("a position after the payment, the lookup answering the mirror's 404: the walk from the valid start meets the payment before the position: settled, the act deciding wherever it lies", async () => {
    const after = endingBy(T.blocks, "1794955100.000000000");
    expect(key(ACT.consensus_timestamp)).toBeLessThan(key(after.timestamp.to));
    const answers = await calls(x402, { ...V1_REF, ...stated(after) }, () => mirrorOf(with_(V1, { byId: NO_ID })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, position: ACT.consensus_timestamp, presented: "yes" });
  });

  // The deciding entry under the id decides only where it lies at or before the walk's head: the lookup can answer an
  // entry in the newest block, after the head, beside which an act under another id could still land unread. The walk
  // is read to its head, so only a later head gives it more to read: no range left (read-status rule 13).
  it("the newest block 43,220,794, the payment's: the SUCCESS under the id, not the act, lies after the head, the end of 43,220,793: pending, never failed, no range left", async () => {
    const ref = { ...V1_REF, expectMemo: B.expectMemo };
    const answers = await calls(x402, ref, () => mirrorOf(with_(V1, { newest: block(43220794) })), ASKED);
    expect(answers.at(-1)).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      search: { at: block(43220793).timestamp.to, walk: { target: 43220794, next: 43220794 } },
      rangeLeft: false,
    });
    // The entry lies in the newest block, so that block is no end yet: the next call goes on past it, and names it.
    const { search } = answers.at(-1) as { search: HederaCursor };
    expect((await calls(x402, ref, () => mirrorOf(V1), { ...ASKED, search })).at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: PAYMENT });
    const begun = await x402(ref, mirrorOf(with_(V1, { newest: block(43220794) }), (() => { let n = 0; return () => ++n <= 4; })()), ASKED);
    expect(begun).toMatchObject({ state: "pending", search: { walk: { target: 43220794, id: ACT.consensus_timestamp } } });
    expect((begun as { search: HederaCursor }).search.walk).not.toHaveProperty("fixed");
  });

  it("X2: another hash: the SUCCESS under the id is not the act, and the walk read whole finds none: failed, instrument-consumed", async () => {
    const ref = { ...V1_REF, expectMemo: B.expectMemo };
    const answers = await calls(x402, ref, () => mirrorOf(V1), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: PAYMENT, position: ACT.consensus_timestamp });
    expect(answers.at(-1)).not.toHaveProperty("carries");
  });
});

describe("B, testnet: an id that never landed, and no act carrying H", () => {
  it("X3: the walk read whole to the end of 43,220,850, past the lapse at 1794955199.000000001: failed, instrument-unused", async () => {
    const answers = await calls(x402, B, () => mirrorOf(V1), ASKED);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
    // Each call but the last answered pending at the walk's place, which the next call read on from.
    for (const a of answers.slice(0, -1)) expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(answers.length).toBeGreaterThan(1);
  });

  it("X4: the newest block 43,220,848: the head, the end of 43,220,847, is after the lapse: failed, instrument-unused", async () => {
    expect(block(43220847).timestamp.to).toBe("1794955200.840527597");
    const answers = await calls(x402, B, () => mirrorOf(with_(V1, { newest: block(43220848) })), ASKED);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: block(43220847).timestamp.to, foreign: [] });
  });

  it("X5: the newest block 43,220,847: the head is the end of 43,220,846, before the lapse, the newest never proven: instrument-live, never failed", async () => {
    expect(block(43220846).timestamp.to).toBe("1794955198.800298468");
    const answers = await calls(x402, B, () => mirrorOf(with_(V1, { newest: block(43220847) })), ASKED);
    const last = answers.at(-1)!;
    expect(last).toMatchObject({ state: "pending", reason: "instrument-live", search: { at: "1794955198.800298468", walk: { target: 43220847, next: 43220847 } } });
  });

  it("X6: one entry of block 43,220,800 left out of the listing: pending where the walk moved on before it, then history-gap", async () => {
    const dropped = inBlock(43220800)[3]!;
    expect(dropped.transaction_id).not.toBe(PAYMENT);
    const h = with_(V1, { listing: listingWith((e) => (e === dropped ? null : e)) });
    await gapAnswered(h, "history-gap", 43220800);
  });

  it("X7: block 43,220,800 left out of the block page: pending where the walk moved on before it, then history-gap", async () => {
    const h = with_(V1, { blocks: T.blocks.filter((b) => b.number !== 43220800) });
    await gapAnswered(h, "history-gap", 43220788);
  });

  it("X8: block 43,220,820's count one more than its listing: pending where the walk moved on before it, then history-gap", async () => {
    const h = with_(V1, { blocks: T.blocks.map((b) => (b.number === 43220820 ? { ...b, count: b.count + 1 } : b)) });
    await gapAnswered(h, "history-gap", 43220820);
  });

  it("X9: an entry of block 43,220,794 moved between 43,220,793's end and 43,220,794's start: pending, then unparseable", async () => {
    const [end, start] = [block(43220793).timestamp.to, block(43220794).timestamp.from];
    expect([end, start]).toEqual(["1794955090.527073104", "1794955090.776381104"]);
    const moved = inBlock(43220794)[0]!;
    expect(moved.transaction_id).not.toBe(PAYMENT);
    const h = with_(V1, { listing: listingWith((e) => (e === moved ? { ...e, consensus_timestamp: "1794955090.600000000" } : e)) });
    await gapAnswered(h, "unparseable", 43220794);
  });

  it("X10: a non-act entry's memo_base64 not base64: the walk reads on past it, and it holds the lapse: search-incomplete, naming it", async () => {
    const odd = inBlock(43220795)[0]!;
    expect(odd).toMatchObject({ nonce: 0, scheduled: false, result: "SUCCESS" });
    const h = with_(V1, { listing: listingWith((e) => (e === odd ? { ...e, memo_base64: "!!" } : e)) });
    const answers = await calls(x402, B, () => mirrorOf(h), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [odd.transaction_id] });
    // The walk was read whole: the item alone holds the answer.
    expect((answers.at(-1) as { search: HederaCursor }).search).toMatchObject({ at: HEAD, walk: { target: 43220851, next: 43220851 }, undecoded: [odd.transaction_id] });
  });

  it("X11: the mirror does not list the block the position names, below its newest, or lists no block at or before an earlier valid start: unreadable, history-gap", async () => {
    const m = mirrorOf(with_(V1, { blocks: T.blocks.filter((b) => b.number !== 43220787) }));
    expect(await x402(B, m, ASKED)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(m.asked).toEqual(["newest block", "id", "blocks"]);
    const later = { ...B, ...stated(block(43220790)) };
    expect(key(later.validStart)).toBeLessThan(key(block(43220790).timestamp.to));
    expect(await x402(later, mirrorOf(with_(V1, { ending: null })), ASKED)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  // A mirror stopped by importer.endDate serves its newest block short, its count what it kept, so the walk never takes
  // the newest block as shown. Where one endpoint answers from two views, a stopped one and a live one, the newest block
  // the read takes can come from the live view and a block's page from the stopped one, whose newest block it is: its
  // short count then agreed with its short listing, and the block read whole. A block's count is now taken only from a
  // page that also lists the block after it, which a view stopped inside the block does not hold.
  it("two views behind the endpoint, one stopped inside the payment's block, 43,220,794, its newest: the stopped view's count of it is never taken, and the read is never failed", async () => {
    const ref = { ...V1_REF, transactionId: B.transactionId, validStart: B.validStart };
    // The stopped importer's endDate, a nanosecond before the payment: block 43,220,794 cut there, its range the file's
    // and its count what it kept, and no entry after it.
    const endDate = key(ACT.consensus_timestamp) - 1n;
    const b794 = block(43220794);
    const kept = inBlock(43220794).filter((e) => key(e.consensus_timestamp) <= endDate);
    expect([kept.length, b794.count]).toEqual([21, 32]);
    const stopped = mirrorOf({
      ...V1,
      blocks: T.blocks.filter((b) => b.number <= 43220794).map((b) => (b.number === 43220794 ? { ...b, count: kept.length } : b)),
      listing: T.listing.filter((e) => key(e.consensus_timestamp) <= endDate),
      byId: NO_ID,
      newest: { ...b794, count: kept.length },
    });
    const live = mirrorOf(with_(V1, { byId: NO_ID }));
    // The balancer: the newest block and the lookup from the live view; the reads of block 43,220,794 and those before
    // it from the stopped view, and later ones from the live view.
    const routed: HederaReader = {
      ...live,
      blockEndingBy: (t) => stopped.blockEndingBy(t),
      blocks: (q) => (q.first <= 43220794 ? stopped.blocks({ first: q.first, last: Math.min(q.last, 43220794) }) : live.blocks(q)),
      transactionsIn: (q) => (key(q.after) < key(b794.timestamp.to) ? stopped.transactionsIn(q) : live.transactionsIn(q)),
    };
    const answers = await calls(x402, ref, () => routed, ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", search: { walk: { next: 43220794 } } });
  });

  // The walk's head is the end of the block before the newest block the endpoint serves at the read (read-status rule
  // 25), until the walk's end is fixed. A call that resumed a walk at the block it carried, and read a newest block
  // below it, took the carried block's head as its own and answered on a head no read of that call served. It now holds
  // there. Before the lapse, as here, a head carried would answer the id live.
  it("a resumed call whose newest block is below the block the walk carries, the id still valid: the head carried from an earlier call decides nothing: pending, search-incomplete", async () => {
    // Every newest-block read after the first is refused, so the walk carries 43,220,847 to its end and stops there.
    const at847 = with_(V1, { newest: block(43220847) });
    let newest = 0;
    const answers = await calls(x402, B, () => mirrorOf(at847, (r) => r !== "newest block" || ++newest === 1), ASKED);
    const carried = answers.map((a) => (a as { search?: HederaCursor }).search).find((s) => s?.walk?.next === 43220847 && s.walk.target === 43220847);
    expect(carried).toMatchObject({ at: block(43220846).timestamp.to });
    expect(carried!.walk).not.toHaveProperty("fixed");
    // A view behind: its newest block is 43,220,840.
    const behind = await x402(B, mirrorOf(with_(V1, { newest: block(43220840) })), { ...ASKED, search: carried });
    expect(behind).toEqual({ state: "pending", reason: "search-incomplete", search: carried, rangeLeft: true, foreign: [] });
    // The same call where the newest block is the one carried: live, at the head this read served.
    expect(await x402(B, mirrorOf(at847), { ...ASKED, search: carried })).toMatchObject({ state: "pending", reason: "instrument-live", rangeLeft: false });
  });

  // A position in the newest block lies above the walk's head, the end of the block before it: the reader has not
  // reached it (read-status rule 18). The walk read the id's window, then went on after the block that ends at or before
  // the position, 43,220,850, and took the walk as whole at its end, below the position, answering as of a head that had
  // not reached the position given, its range read.
  it("a position naming the newest block 43,220,851, above the walk's head, the end of 43,220,850: pending, search-incomplete, range left, no walk made", async () => {
    expect(key(block(43220851).timestamp.to)).toBeGreaterThan(key(HEAD));
    for (const n of [43220851, 43220900]) {
      const m = mirrorOf(V1);
      const ref = { ...B, position: { number: BigInt(n), hash: V1_REF.position!.hash } };
      expect(await x402(ref, m, ASKED)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
      expect(m.asked).toEqual(["newest block", "id"]);
    }
  });

  // The walk's end (read-status rule 25): the newest block read by the call that shows the id can land no more, whatever
  // the mirror's newest block is at a later call. The walk followed the newest block at every call, so on a network that
  // makes blocks faster than the calls read them it was never whole, and `through` moved with each call.
  const movingTo = (first: number) => (i: number) => with_(V1, { newest: block(i === 0 ? first : 43220851) });
  const THROUGH = block(43220847).timestamp.to;
  /** A mirror that answers `n` reads a call. */
  const limited = (n: number) => {
    let served = 0;
    return () => ++served <= n;
  };

  it("the end, by the lapse: the first call's newest block 43,220,848, every later call's 43,220,851, the id lapsed in 43,220,847: failed, instrument-unused, through the end of 43,220,847", async () => {
    const asked: string[] = [];
    const answers = await calls(x402, B, (i) => mirrorOf(movingTo(43220848)(i), (r) => (asked.push(r), true)), ASKED);
    expect(answers.length).toBeGreaterThan(1);
    expect((answers[0] as { search: HederaCursor }).search.walk).toMatchObject({ target: 43220848, fixed: true });
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: THROUGH, foreign: [] });
    // The newest block is asked by the call that starts the walk, and once more where the walk reaches its end.
    expect(asked.filter((r) => r === "newest block")).toEqual(["newest block", "newest block"]);
  });

  // The walk's end is a head an earlier call read: one a view behind has not reached is not answered from.
  it("a resumed call whose newest block is below the walk's end: pending, search-incomplete, never failed; and one whose newest block is the end, failed", async () => {
    // Every newest-block read after the first is refused, so the walk carries 43,220,851 to its end and stops there.
    let newest = 0;
    const answers = await calls(x402, B, () => mirrorOf(V1, (r) => r !== "newest block" || ++newest === 1), ASKED);
    const carried = answers.map((a) => (a as { search?: HederaCursor }).search).find((s) => s?.walk?.next === 43220851 && s.walk.target === 43220851);
    expect(carried).toMatchObject({ at: HEAD, walk: { fixed: true } });
    const behind = await x402(B, mirrorOf(with_(V1, { newest: block(43220840) })), { ...ASKED, search: carried });
    expect(behind).toEqual({ state: "pending", reason: "search-incomplete", search: carried, rangeLeft: true, foreign: [] });
    expect(await x402(B, mirrorOf(V1), { ...ASKED, search: carried })).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
    // A place past the newest block's start, which no walk reaches: never a head the mirror has not reached.
    const past = { ...carried!, at: "1794955300.000000000" };
    expect(await x402(B, mirrorOf(V1), { ...ASKED, search: past })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("the end, by the id met: the entry under the id, not the act, found by the lookup of the first call, its newest block 43,220,848: failed, instrument-consumed, through the end of 43,220,847", async () => {
    const answers = await calls(x402, { ...V1_REF, expectMemo: B.expectMemo }, (i) => mirrorOf(movingTo(43220848)(i)), ASKED);
    expect((answers[0] as { search: HederaCursor }).search.walk).toMatchObject({ target: 43220848, fixed: true });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: PAYMENT, through: THROUGH });
  });

  it("the end, before the lapse: the first call's newest block 43,220,847, the id still valid at its head: the walk goes on to the newest block of the call that reaches it, and reads through the lapse", async () => {
    const answers = await calls(x402, B, (i) => mirrorOf(movingTo(43220847)(i)), ASKED);
    expect((answers[0] as { search: HederaCursor }).search.walk).not.toHaveProperty("fixed");
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
  });

  it("the end, by the id met in the walk, every call's lookup answering the mirror's 404: the first call's newest block 43,220,800, before the lapse: failed, instrument-consumed, through the end of 43,220,799", async () => {
    // The first call is served three transaction pages, the third holding the entry under the id, in block 43,220,794.
    const ref = { ...V1_REF, expectMemo: B.expectMemo };
    const answers = await calls(x402, ref, (i) => {
      let pages = 0;
      return mirrorOf(with_(V1, { byId: NO_ID, newest: block(i === 0 ? 43220800 : 43220851) }), (r) => i > 0 || (r === "transactions" ? ++pages <= 3 : pages < 3));
    }, ASKED);
    const walk = (answers[0] as { search: HederaCursor }).search.walk!;
    expect(walk).toMatchObject({ target: 43220800, fixed: true, id: ACT.consensus_timestamp });
    expect(walk.next).toBeLessThan(43220800);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: PAYMENT, through: block(43220799).timestamp.to });
  });

  // The entry that consumed the id, met in an earlier call, was read again by its id once the walk was whole, to name it: a
  // mirror that no longer held it answered `unreadable`, `history-gap`, at every call from then on.
  it.each([["x402/exact/hedera", x402], ["mpp/charge/lcp/hedera", mpp]] as const)("%s: the entry under the id, which the first call's lookup found, dropped by the mirror before the walk is whole: failed, instrument-consumed, naming it, the lookup not asked again", async (_, status) => {
    const ref = { ...V1_REF, expectMemo: B.expectMemo };
    const asked: string[] = [];
    const answers = await calls(status, ref, (i) => {
      const n = limited(i === 0 ? 5 : 16);
      return mirrorOf(with_(V1, i === 0 ? {} : { byId: NO_ID }), (r) => n() && (asked.push(r), true));
    }, ASKED);
    expect(answers.length).toBeGreaterThan(1);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: PAYMENT, position: ACT.consensus_timestamp, signer: "0.0.11505932" });
    expect(asked.filter((r) => r === "id")).toEqual(["id"]);
  });

  it("the payment given as another act at the first call, and given no more: read again by its id, and settled as the act; where the mirror no longer holds it, history-gap, never settled from the position", async () => {
    const others = [{ transaction: PAYMENT }];
    const first = await x402(V1_REF, mirrorOf(V1, limited(5)), { ...ASKED, others });
    expect(first).toMatchObject({ state: "pending", search: { walk: { id: ACT.consensus_timestamp, entry: { result: "succeeded", carries: true, party: "payer", account: "payee" } } } });
    const { search } = first as { search: HederaCursor };
    expect((await calls(x402, V1_REF, () => mirrorOf(V1), { ...ASKED, others, search })).at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", carries: "given" });
    expect((await calls(x402, V1_REF, () => mirrorOf(V1), { ...ASKED, search })).at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, presented: "yes" });
    // The walk lists no block that holds it any more: the position it resumes from is past block 43,220,794.
    const past = (await calls(x402, V1_REF, (i) => mirrorOf(V1, limited(i === 0 ? 4 : 5)), { ...ASKED, others })).map((a) => (a as { search?: HederaCursor }).search).find((c) => (c?.walk?.next ?? 0) > 43220794);
    expect(past).toBeDefined();
    expect((await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID })), { ...ASKED, search: past })).at(-1)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("the end, where the id's validity ended before the position: the first call's newest block 43,220,848: failed, instrument-unused, through the end of 43,220,847", async () => {
    const ref = { ...B, validDuration: 20, ...stated(endingBy(T.blocks, "1794955190.000000000")) };
    const answers = await calls(x402, ref, (i) => mirrorOf(movingTo(43220848)(i), limited(i === 0 ? 5 : 16)), ASKED);
    expect((answers[0] as { search: HederaCursor }).search.walk).toMatchObject({ target: 43220848, fixed: true, window: true });
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: THROUGH, foreign: [] });
  });

  it("a walk whose end is fixed, given to a reference whose id is valid past every block it read: unparseable, nothing read", async () => {
    const first = await x402(B, mirrorOf(with_(V1, { newest: block(43220848) })), ASKED);
    const { search } = first as { search: HederaCursor };
    expect(search.walk).toMatchObject({ fixed: true });
    const m = mirrorOf(V1);
    expect(await x402({ ...B, validDuration: 3600 }, m, { ...ASKED, search })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(m.asked).toEqual([]);
  });

  it("one read a call: no transaction is listed twice, and a block page asks again only the last block the page before it listed, whose count waits for the block after it", async () => {
    const pages: number[][] = [];
    const listed: string[] = [];
    // The first call makes its three reads before the walk, the newest block, the lookup and the block the position
    // names, and one walk read; every later call one read.
    const answers = await calls(x402, B, (i) => {
      let served = i === 0 ? -3 : 0;
      const m = mirrorOf(V1, () => ++served <= 1);
      return {
        ...m,
        blocks: async (q) => {
          const p = await m.blocks(q);
          // The walk's block pages: the read of the block the position names asks that one block alone.
          if (q.last > q.first) pages.push(p.map((b) => b.number));
          return p;
        },
        transactionsIn: async (q) => {
          const p = await m.transactionsIn(q);
          listed.push(...p.transactions.map((e) => e.consensus_timestamp));
          return p;
        },
      };
    }, ASKED);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
    expect(answers.length).toBeGreaterThan(10);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.length).toBe(T.listing.filter((e) => key(e.consensus_timestamp) > key(block(43220787).timestamp.to) && key(e.consensus_timestamp) <= key(HEAD)).length);
    for (let k = 1; k < pages.length; k++) expect(pages[k]![0]).toBe(pages[k - 1]!.at(-1));
  });

  // The walk started at the earlier of the position and the valid start, which the buyer chooses, and read everything from
  // there: a valid start far before the position lengthened the walk by the whole time between, at the buyer's choice.
  // Below the position only the presented id's own window can hold what the answer needs (read-status rule 4), so the
  // walk now reads that window's blocks and then goes on from the block the position names.
  it("a window that ends 91 seconds before the position: the walk reads the window's blocks and those after the position, and nothing between", async () => {
    const windowEnd = key(B.validStart) + 20_000_000_000n;
    const last = T.blocks.find((b) => key(b.timestamp.to) >= windowEnd)!;
    const before = endingBy(T.blocks, "1794955190.000000000");
    expect([last.number, before.number]).toEqual([43220798, 43220841]);
    const ref = { ...B, validDuration: 20, ...stated(before) };
    const listed: string[] = [];
    const answers = await calls(x402, ref, () => {
      const m = mirrorOf(V1);
      return {
        ...m,
        transactionsIn: async (q) => {
          const p = await m.transactionsIn(q);
          listed.push(...p.transactions.map((e) => e.consensus_timestamp));
          return p;
        },
      };
    }, ASKED);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
    const between = (e: { consensus_timestamp: string }) => key(e.consensus_timestamp) > key(last.timestamp.to) && key(e.consensus_timestamp) <= key(before.timestamp.to);
    expect(listed.filter((t) => between({ consensus_timestamp: t }))).toEqual([]);
    const walked = T.listing.filter((e) => key(e.consensus_timestamp) > key(block(43220787).timestamp.to) && key(e.consensus_timestamp) <= key(HEAD) && !between(e));
    expect(listed).toEqual(walked.map((e) => e.consensus_timestamp));
  });

  // On the call that starts the walk, the reads before it, the newest block, the lookup and the block the position names,
  // after which the walk starts, are made once, and the walk's start is a place the next call reads on from without
  // them, the walk carrying that block and its end: a walk read that fails on that call answers pending at the walk's
  // start, and one that fails where a later call began, unreadable.
  it("the first block page refused on the call that starts the walk: pending, search-incomplete, at the walk's start; the next call, refused alike, unreadable, transport", async () => {
    const refusing = () => {
      let read = 0;
      return mirrorOf(V1, (r) => r !== "blocks" || ++read === 1);
    };
    const first = await x402(B, refusing(), ASKED);
    const issued = { number: 43220787, at: block(43220787).timestamp.to };
    // Its newest block, 43,220,851, starts after the id's validity: it is the walk's end. The digests bind the place to
    // the payment.
    expect(first).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { at: block(43220787).timestamp.to, walk: { target: 43220851, fixed: true, next: 43220788, issued, for: expect.stringMatching(/^0x[0-9a-f]{64}$/), check: expect.stringMatching(/^0x[0-9a-f]{64}$/) } },
      rangeLeft: true,
      foreign: [],
    });
    // The next call reads no block the position names: its first read is the walk's block page.
    const later = mirrorOf(V1, (r) => r !== "blocks");
    expect(await x402(B, later, { ...ASKED, search: (first as { search: HederaCursor }).search })).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(later.asked).toEqual([]);
  });

  it("X14: a mirror that refuses every read after two transaction pages, then one that serves one read a call: each call moves on, and the last ends as X3", async () => {
    let pages = 0;
    const first = await x402(B, mirrorOf(V1, (r) => (r === "transactions" ? ++pages <= 2 : pages < 2)), ASKED);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    const at = (first as { search: HederaCursor }).search;
    expect(at.walk).toMatchObject({ target: 43220851, listed: expect.any(Number) });
    expect(key(at.walk!.after!)).toBeGreaterThan(key(at.at));
    // One read a call: each answer's position is past the one before, and the walk ends whole.
    const answers = await calls(x402, B, () => {
      let served = false;
      return mirrorOf(V1, () => (served ? false : (served = true)));
    }, { ...ASKED, search: at });
    const places = [at, ...answers.slice(0, -1).map((a) => (a as { search: HederaCursor }).search)].map((s) => JSON.stringify(s));
    expect(new Set(places).size).toBe(places.length);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "consensus", through: HEAD, foreign: [] });
  });
});

/**
 * A fault the walk meets in block `at`: a call that moved on before it answers `pending`, `search-incomplete`, at the
 * walk's place at or before that block, never past it, and the call that begins there answers `unreadable` by the
 * fault's reason, as every later call from that place does.
 */
async function gapAnswered(h: Holdings, reason: "history-gap" | "unparseable", at: number): Promise<void> {
  const answers = await calls(x402, B, () => mirrorOf(h), ASKED);
  expect(answers.at(-1)).toEqual({ state: "unreadable", reason, foreign: [] });
  const held = answers.at(-2)!;
  expect(held).toMatchObject({ state: "pending", reason: "search-incomplete" });
  const search = (held as { search: HederaCursor }).search;
  expect(search.walk!.next).toBeLessThanOrEqual(at);
  expect(await x402(B, mirrorOf(h), { ...ASKED, search })).toEqual({ state: "unreadable", reason, foreign: [] });
}

describe("X12 and X13: an entry whose rows a mirror may have dropped", () => {
  it("X12: the payment's token_transfers empty, as a mirror with persist.tokens off lists it: undecoded, never failed; named by the lookup, unparseable", async () => {
    const shorn = { ...ACT, token_transfers: [] };
    const listing = listingWith((e) => (e === ACT ? shorn : e));
    const answers = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID, listing })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [PAYMENT] });
    const byId = new Map([[PAYMENT, [shorn]]]);
    expect(await x402(V1_REF, mirrorOf(with_(V1, { byId, listing })), ASKED)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  // Guard (b): a payer's transfer carrying H whose rows debit the payer alone and credit another account, with no token
  // or NFT row, is what a mirror with persist.tokens off lists of the payer's token payment to the payee beside an HBAR
  // transfer to that account. No test held such an entry: the read kit makes its acts to another account in a token.
  it("a real HBAR-only transfer of the payer's to another account, its memo made H's string: held, since a dropped token table could hide a credit to the payee; never failed", async () => {
    const ID = "0.0.7399329-1794955075-309436349";
    const real = T.listing.find((e) => e.transaction_id === ID)!;
    expect(real).toMatchObject({ name: "CRYPTOTRANSFER", result: "SUCCESS", memo_base64: "", token_transfers: [], nft_transfers: [], staking_reward_transfers: [] });
    expect(real.transfers).toContainEqual({ account: "0.0.9385142", amount: 10000000, is_approval: false });
    const carrying = { ...real, memo_base64: Buffer.from(B.expectMemo, "utf8").toString("base64") };
    const ref = { ...B, payer: "0.0.7399329" };
    const answers = await calls(x402, ref, () => mirrorOf(with_(V1, { listing: listingWith((e) => (e === real ? carrying : e)) })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [ID] });
  });

  it("X13: the payment's transfers empty, its token rows kept: they debit the buyer and credit the payee: settled", async () => {
    const listing = listingWith((e) => (e === ACT ? { ...ACT, transfers: [] } : e));
    const answers = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID, listing })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, signer: "0.0.11505932" });
  });
});

// A staking reward paid in a transaction is in the rewarded account's HBAR row, which `transfers` lists as the account's
// total change, so the read takes each reward row back out and adds the fee back to the fee payer. A mirror run with
// persist.cryptoTransferAmounts off lists no HBAR row and still lists the reward rows, from their own table: taking a
// reward back out of an account no row lists then invented a debit of it, which made a second signer, or the payee one,
// and the payment that landed read failed. Neither adjustment is made to an entry that lists no HBAR row.
describe("a staking reward row beside a dropped HBAR table", () => {
  const SETTLER = "0.0.11505931";
  const R = 50_000_000;
  // V1's payment where its fee payer, the settler, is staked and is paid a pending reward R in it (HIP-406): its HBAR
  // row is its total change, the reward less the fee, and 0.0.800 pays the reward.
  const REWARDED: MirrorEntry = {
    ...ACT,
    transfers: [
      { account: "0.0.800", amount: -R, is_approval: false },
      { account: "0.0.802", amount: ACT.charged_tx_fee!, is_approval: false },
      { account: SETTLER, amount: R - ACT.charged_tx_fee!, is_approval: false },
    ],
    staking_reward_transfers: [{ account: SETTLER, amount: R }],
  };

  it("every table listed: the reward taken back out of the settler's row and the fee added back, the token rows decide: settled", async () => {
    const listing = listingWith((e) => (e === ACT ? REWARDED : e));
    const answers = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID, listing })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, signer: "0.0.11505932", presented: "yes" });
  });

  it("the same entry with its transfers empty, its reward row kept: no debit of the settler is made up, the token rows decide: settled, by the lookup and by the walk", async () => {
    const shorn = { ...REWARDED, transfers: [] };
    const listing = listingWith((e) => (e === ACT ? shorn : e));
    const byId = new Map([[PAYMENT, [shorn]]]);
    const looked = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId, listing })), ASKED);
    expect(looked.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, signer: "0.0.11505932" });
    const walked = await calls(x402, V1_REF, () => mirrorOf(with_(V1, { byId: NO_ID, listing })), ASKED);
    expect(walked.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT, signer: "0.0.11505932" });
  });

  // A real mainnet HBAR transfer, 0.0.1155594 to 0.0.10096910, which pays its receiver a staking reward: as the payment
  // of a reference made for its id, its memo made H's LCP string.
  describe("the payee staked: a real mainnet HBAR transfer that pays its receiver a reward", () => {
    const M = recorded("mainnet");
    const ID = "0.0.1155594-1764529386-040289007";
    const real = M.listing.find((e) => e.transaction_id === ID)!;
    const ref: HederaRef = {
      network: "hedera:mainnet",
      transactionId: ID,
      validStart: "1764529386.040289007",
      validDuration: 180,
      expectMemo: B.expectMemo,
      payer: "0.0.1155594",
      payee: "0.0.10096910",
      presented: {
        nodes: ["0.0.13"],
        maxFee: "100000000",
        transfer: {
          hbar: [
            { account: "0.0.1155594", amount: "-2074401881", isApproval: false },
            { account: "0.0.10096910", amount: "2074401881", isApproval: false },
          ],
          tokens: [],
        },
      },
    };
    const carrying = { ...real, memo_base64: Buffer.from(B.expectMemo, "utf8").toString("base64") };
    const holdings = (entry: MirrorEntry, byId: Map<string, MirrorEntry[]>): Holdings => ({
      network: "hedera:mainnet",
      blocks: M.blocks,
      listing: M.listing.map((e) => (e === real ? entry : e)),
      byId,
      newest: M.blocks.at(-1)!,
    });
    const asked = ASKED;
    Object.assign(ref, stated(endingBy(M.blocks, ref.validStart)));

    it("the recorded entry: the receiver's row holds the reward, which 0.0.800 pays, and the fee is the sender's", () => {
      expect(real).toMatchObject({ name: "CRYPTOTRANSFER", result: "SUCCESS", memo_base64: "", charged_tx_fee: 69605, token_transfers: [], nft_transfers: [] });
      expect(real.staking_reward_transfers).toEqual([{ account: "0.0.10096910", amount: 137859192 }]);
    });

    it("every table listed: the reward taken back out of the payee's row: settled, the body presented", async () => {
      const answers = await calls(x402, ref, () => mirrorOf(holdings(carrying, NO_ID)), asked);
      expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: ID, signer: "0.0.1155594", presented: "yes" });
    });

    it("its transfers empty, its reward row kept: no debit of the payee is made up, and the entry, which moves nothing a row shows, is held: never failed", async () => {
      const shorn = { ...carrying, transfers: [] };
      const walked = await calls(x402, ref, () => mirrorOf(holdings(shorn, NO_ID)), asked);
      expect(walked.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [ID] });
      const byId = new Map([[ID, [shorn]]]);
      expect(await x402(ref, mirrorOf(holdings(shorn, byId)), asked)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    });
  });
});

// A transaction a schedule executes is listed under the schedule's transaction id with `scheduled` true. The walk passed
// every such entry, so a payer's scheduled transfer carrying H to the payee was never read, and a presented id that never
// landed read failed. The chain charges a scheduled transaction's fee to the schedule's payer, which the entry does not
// name, so its rows are read with no fee added back: where they debit the payer alone, spending no allowance, it is the
// payer's own act; where they debit another account, or none, they cannot show whose act it is, and it is held.
describe("scheduled executions", () => {
  it("a real testnet scheduled transfer, its memo made H's LCP string, its rows debiting the payer alone, fee and all: the payer's act, settled", async () => {
    const SCHEDULED = "0.0.4996840-1794955064-021729386";
    const real = T.listing.find((e) => e.transaction_id === SCHEDULED)!;
    expect(real).toMatchObject({ name: "CRYPTOTRANSFER", result: "SUCCESS", scheduled: true, nonce: 0, charged_tx_fee: 176023, token_transfers: [] });
    expect(real.transfers!.filter((r) => r.amount < 0)).toEqual([{ account: "0.0.9385142", amount: -10000000, is_approval: false }]);
    const carrying = { ...real, memo_base64: Buffer.from(B.expectMemo, "utf8").toString("base64") };
    const ref = { ...B, payer: "0.0.9385142", payee: "0.0.4996837" };
    const answers = await calls(x402, ref, () => mirrorOf(with_(V1, { listing: listingWith((e) => (e === real ? carrying : e)) })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: SCHEDULED, position: real.consensus_timestamp, signer: "0.0.9385142", presented: "no" });
  });

  it("X1's reference, V1's payment made a scheduled execution: its rows debit the settler's fee beside the buyer's token, so they show no one signer: held, never failed", async () => {
    const ref = { ...V1_REF, transactionId: B.transactionId, validStart: B.validStart };
    const listing = listingWith((e) => (e === ACT ? { ...ACT, scheduled: true } : e));
    const answers = await calls(x402, ref, () => mirrorOf(with_(V1, { listing })), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [PAYMENT] });
  });
});

// ── V2, mainnet: a real failed id, on the lcp method's Hedera rail ─────────────────────────────────────────────────────

describe("V2, mainnet: the id's failed result, read on mpp/charge/lcp/hedera", () => {
  const M = recorded("mainnet");
  const ID = "0.0.9756569-1764529305-829229868";
  const byId = new Map([[ID, EMPTY_WINDOWS.byId.transactions as MirrorEntry[]]]);
  const h: Holdings = { network: "hedera:mainnet", blocks: M.blocks, listing: M.listing, byId, newest: M.blocks.at(-1)! };
  // Constructed for that id: the buyer pays its own fee, so the id's account is the payer; the memo is H's LCP string,
  // where the recorded one is empty, which `bound` refuses; the body's other members are not shown by a failed record.
  const ref: HederaRef = {
    network: "hedera:mainnet",
    transactionId: ID,
    validStart: "1764529305.829229868",
    validDuration: 120,
    expectMemo: B.expectMemo,
    payer: "0.0.9756569",
    payee: "0.0.1234",
    presented: {
      nodes: ["0.0.27"],
      maxFee: "100000000",
      transfer: { hbar: [], tokens: [{ token: "0.0.456858", rows: [{ account: "0.0.9756569", amount: "-1", isApproval: false }, { account: "0.0.1234", amount: "1", isApproval: false }] }] },
    },
  };

  it("V2: the entry under the id, recorded on 2026-11-30, is the one the listing holds on 2026-12-10", () => {
    expect(M.listing.find((e) => e.transaction_id === ID)).toEqual(byId.get(ID)![0]);
  });

  it("V2: the walk read whole to the end of 87,908,998 finds no act carrying H: failed, instrument-consumed, naming the failed result", async () => {
    expect(M.blocks.at(-2)!.timestamp.to).toBe("1764529431.456560000");
    const answers = await calls(mpp, { ...ref, ...stated(endingBy(M.blocks, ref.validStart)) }, () => mirrorOf(h), ASKED);
    expect(answers.at(-1)).toEqual({
      state: "failed",
      reason: "instrument-consumed",
      transaction: ID,
      position: "1764529310.852407000",
      finality: "consensus",
      moved: [],
      through: M.blocks.at(-2)!.timestamp.to,
      foreign: [],
    });
  });
});

// ── V3, previewnet: across the cutover ─────────────────────────────────────────────────────────────────────────────────

describe("V3, previewnet: the walk across the cutover from record files to block streams", () => {
  const P = recorded("previewnet");
  const b = (n: number) => P.blocks.find((x) => x.number === n)!;
  const h: Holdings = { network: "hedera:previewnet", blocks: P.blocks, listing: P.listing, byId: NO_ID, newest: b(8026) };
  // A reference whose id never landed, its window inside the walk: valid from the end of block 8,015 for 120 s.
  const ref: HederaRef = { ...B, network: "hedera:previewnet", transactionId: "0.0.11505931-1795558010-810234292", validStart: "1795558010.810234292" };

  it("V3: the record file 8,020, then the block stream's 8,021, its previous_hash 8,020's hash, and 8,022 with none", () => {
    const one = (n: number) => F.previewnet.calls.find((c) => c.request === `/api/v1/blocks/${n}`)!.answer;
    expect(one(8020)).toMatchObject({ number: 8020, name: "2026-11-24T22_06_59.184766512Z.rcd.gz" });
    expect(one(8021)).toMatchObject({ number: 8021, name: "0000000000000008021.blk", previous_hash: one(8020)["hash"] });
    expect(b(8022)).toMatchObject({ count: 0, timestamp: { from: "1795558080.391141862", to: "1795558080.391141862" } });
  });

  it("V3: walked whole to the end of 8,025, with no entry under the id and no act carrying H: failed, instrument-unused", async () => {
    const m = mirrorOf(h);
    const answers = await calls(x402, { ...ref, ...stated(endingBy(P.blocks, ref.validStart)) }, () => m, ASKED);
    expect(answers).toEqual([{ state: "failed", reason: "instrument-unused", finality: "consensus", through: b(8025).timestamp.to, foreign: [] }]);
    expect(m.asked).toEqual(["newest block", "id", "blocks", "blocks", "transactions"]);
  });
});

// The position at issue held to the ledger (read-status rules 4 and 19): the mirror's block under the number the
// position states must be the one whose hash it states. A read that held it to nothing proved absence from a position
// that names another chain's block, or none.
describe("the position's hash, held to the block the mirror lists under its number", () => {
  const hash = V1_REF.position!.hash;
  /** The position's hash, its last digit one more, the spelling kept. */
  const other = (hash.slice(0, -1) + (hash.endsWith("8") ? "9" : "8")) as `0x${string}`;
  const at = (h: `0x${string}`): Pick<HederaRef, "position"> => ({ position: { number: 43220787n, hash: h } });

  it("another hash, the id lapsed and no act carrying H: unreadable, position-mismatch, at every call, never failed", async () => {
    for (const status of [x402, mpp]) {
      expect(await calls(status, { ...B, ...at(other) }, () => mirrorOf(V1), ASKED)).toEqual([{ state: "unreadable", reason: "position-mismatch", foreign: [] }]);
    }
  });

  it("another hash, the lookup answering the mirror's 404: the walk of the call still looks for the act, and the one it meets stands: settled", async () => {
    const answers = await calls(x402, { ...V1_REF, ...at(other) }, () => mirrorOf(with_(V1, { byId: NO_ID })), ASKED);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ state: "settled", transaction: PAYMENT, presented: "yes" });
  });

  it("the hash as a JSON-RPC relay gives it, the first 32 bytes of the mirror's: the position is held, failed, instrument-unused", async () => {
    const answers = await calls(x402, { ...B, ...at(hash.slice(0, 66) as `0x${string}`) }, () => mirrorOf(V1), ASKED);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused", through: HEAD });
  });

  it("a walk carried to a read of another payment under the same position: unparseable, nothing read", async () => {
    const { search } = (await x402(B, mirrorOf(V1), ASKED)) as { search: HederaCursor };
    for (const other of [{ ...B, transactionId: PAYMENT }, { ...B, expectMemo: V1_REF.expectMemo }, { ...B, payee: "0.0.9" }]) {
      const m = mirrorOf(V1);
      expect(await x402(other, m, { ...ASKED, search })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
      expect(m.asked).toEqual([]);
    }
  });

  it("a walk edited in one member: unparseable, nothing read", async () => {
    const { search } = (await x402(B, mirrorOf(V1), ASKED)) as { search: HederaCursor };
    const { walk } = search;
    const { fixed: _fixed, ...open } = walk!;
    for (const edited of [{ ...search, walk: { ...walk!, target: 43220840 } }, { ...search, walk: open }, { ...search, undecoded: [PAYMENT] }, { ...search, at: HEAD }] as HederaCursor[]) {
      const m = mirrorOf(V1);
      expect(await x402(B, m, { ...ASKED, search: edited })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
      expect(m.asked).toEqual([]);
    }
  });

  it("a walk carried to a reference that names the same block by another hash: unparseable, nothing read", async () => {
    const { search } = (await x402(B, mirrorOf(V1), ASKED)) as { search: HederaCursor };
    const m = mirrorOf(V1);
    expect(await x402({ ...B, ...at(other) }, m, { ...ASKED, search })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(m.asked).toEqual([]);
  });
});

// A walk read whole to its end that still cannot answer `failed` goes on looking above it (read-status rules 13, 19 and
// 25). Its position carried the end, and every later call from it read no block: a payment that landed after the end was
// never found by a caller that kept the search position.
describe("a walk held at its end", () => {
  /**
   * V1's chain, edited: the payment carries no H (its memo emptied), a stranger's crypto transfer that moves nothing
   * carries it, in block 43,220,795, which the read cannot decode (the profile's rule 14) and anyone who knows H can
   * send, and the payer's own transfer carrying H, under another id, lands in block 43,220,849.
   */
  const strangers = inBlock(43220795)[0]!;
  const slot = inBlock(43220849)[0]!;
  const STRANGER = "0.0.4242-1794955080-000000001";
  const RETRY = "0.0.11505931-1794955199-000000005";
  const listing = listingWith((e) => {
    if (e === ACT) return { ...e, memo_base64: "" };
    if (e === slot) return { ...ACT, transaction_id: RETRY, valid_start_timestamp: "1794955199.000000005", consensus_timestamp: slot.consensus_timestamp };
    if (e !== strangers) return e;
    const fee = 100000;
    return {
      ...ACT,
      consensus_timestamp: e.consensus_timestamp,
      transaction_id: STRANGER,
      charged_tx_fee: fee,
      transfers: [{ account: "0.0.4242", amount: -fee, is_approval: false }, { account: "0.0.802", amount: fee, is_approval: false }],
      token_transfers: [],
    };
  });
  const REF: HederaRef = { ...B, expectMemo: V1_REF.expectMemo };
  const at = (newest: number) => mirrorOf(with_(V1, { listing, byId: NO_ID, newest: block(newest) }));

  it.each([["x402/exact/hedera", x402], ["mpp/charge/lcp/hedera", mpp]] as const)("%s: the payer's retry lands after the end: settled, from the position carried", async (_, status) => {
    const first = (await calls(status, REF, () => at(43220848), ASKED)).at(-1) as { search: HederaCursor };
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, undecoded: [STRANGER], search: { at: block(43220847).timestamp.to } });
    // The mirror's newest block the same: nothing more to read.
    expect(await status(REF, at(43220848), { ...ASKED, search: first.search })).toMatchObject({ state: "pending", rangeLeft: false, undecoded: [STRANGER] });
    expect((await calls(status, REF, () => at(43220851), { ...ASKED, search: first.search })).at(-1)).toMatchObject({ state: "settled", transaction: RETRY, presented: "no" });
  });

  it("the stranger's transfer given as another act after the end was reached: failed, through the head then read to", async () => {
    const first = (await calls(x402, REF, () => at(43220848), ASKED)).at(-1) as { search: HederaCursor };
    const others = [{ transaction: STRANGER }];
    expect((await calls(x402, REF, () => at(43220849), { ...ASKED, others, search: first.search })).at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused", through: block(43220848).timestamp.to });
  });
});
