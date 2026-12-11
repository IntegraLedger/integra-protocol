// x402-exact-starknet.md, rules 13 to 15: what can change on Starknet after a call read it, and what a later call then
// answers. Before: an act found below the final mark was forgotten, so that a node behind it answered `failed`; a
// `failed` answer stated a block a reorganisation can undo as the one its absence is proven through; a payment whose
// payer's account then moved to a class that keeps its used nonces elsewhere read `failed`; and the search's position
// passed blocks a reorganisation can replace, so that an act that landed in one was never found.
//
// The payer can sign a copy of a payment under the same nonce with a later Execute Before, as a client that retries
// does: it can land after the first copy's Execute Before has passed. The node is constructed, its reference
// x402-exact-starknet.json's S5.ref, at that file's position at issue, block 800.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkOf } from "../src/internal/search-position.js";
import { exactStarknet, type StarknetCursor, type StarknetReader, type StarknetStatus } from "../src/starknet.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-starknet.json", import.meta.url), "utf8"));
const REF = { ...V.S5.ref, position: { number: 800n, hash: V.S5.blocks["800"] } };
const TRANSFER_EVENT = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9";
const EXECUTE_FROM_OUTSIDE = "0x34cc13b274446654ca3233ed2c1620d4c5d1d32fd20b47146a3371064bdc57d";
const EXECUTE = "0x15d40a3d6ca2ac30f4031e42be28da9b056fef9bb7357ac5e85627ee876e5ad";
const BEFORE = BigInt(REF.settleBy);
const TX = "0x4c2f";
/** The search position of this payment's search from the position at issue, as the read seals it (profile rule 12). */
const FROM_ISSUE: StarknetCursor = { payment: V.S5.payment, from: 800n, check: checkOf([V.S5.payment], { payment: V.S5.payment, from: 800n }) };
const Q = { act: "payment", finality: "ACCEPTED_ON_L1" } as const;

interface Node {
  /** The newest block at ACCEPTED_ON_L1, and the newest, each with its timestamp in seconds from `Execute Before`. */
  final: [block: bigint, seconds: bigint];
  latest: [block: bigint, seconds: bigint];
  /** The payment, where the node has it: its block, its mark, and its own Execute Before in seconds from the one presented. */
  act?: { block: bigint; mark: "ACCEPTED_ON_L1" | "ACCEPTED_ON_L2" | "PRE_CONFIRMED"; before?: bigint };
  /** The block of each other account's transfer of the asset, one event a page. */
  others?: bigint[];
  /** Whether the account's nonce reads valid at every block, its class from block 1060 on keeping its nonces elsewhere. */
  replaced?: boolean;
  /** Whether the node fails every read of the account's class. */
  noClass?: boolean;
}

function node({ final, latest, act, others = [], replaced, noClass }: Node): StarknetReader {
  const transfer = (from: string, transaction: string, blockNumber: bigint) => ({
    fromAddress: REF.asset,
    keys: [TRANSFER_EVENT, from, REF.payee],
    data: ["0x2710", "0x0"],
    transaction,
    blockNumber,
  });
  const events = [
    ...others.map((b, i) => transfer("0x777", `0x${(0x9000 + i).toString(16)}`, b)),
    ...(act === undefined ? [] : [transfer(REF.from, TX, act.block)]),
  ].sort((a, b) => Number(a.blockNumber - b.blockNumber));
  const { caller, calls } = REF.presented;
  const signed = [caller, REF.nonce, "0x1", `0x${(BEFORE + (act?.before ?? 0n)).toString(16)}`, "0x1", calls[0].to, calls[0].selector, "0x3", ...calls[0].calldata, "0x1", "0x1234"];
  return {
    network: "starknet:SN_SEPOLIA",
    async head(mark) {
      const [number, seconds] = mark === "ACCEPTED_ON_L1" ? final : latest;
      return { number, timestamp: BEFORE + seconds };
    },
    async receipt(tx) {
      if (act === undefined || act.block > latest[0] || BigInt(tx) !== BigInt(TX)) return null;
      const { transaction: _tx, blockNumber: _block, ...event } = transfer(REF.from, TX, act.block);
      return { finality: act.mark, execution: "SUCCEEDED", blockNumber: act.mark === "PRE_CONFIRMED" ? null : act.block, events: [event] } as never;
    },
    async trace() {
      return { contract: caller, selector: EXECUTE, calldata: ["0x1"], reverted: false, calls: [{ contract: REF.from, selector: EXECUTE_FROM_OUTSIDE, calldata: signed, reverted: false, calls: [] }] } as never;
    },
    async nonceValid(_account, _nonce, block) {
      return replaced === true || act === undefined || block < act.block;
    },
    async classHash(_account, block) {
      if (noClass === true) throw new Error("rate limited");
      return replaced === true && block >= 1060n ? "0xc1a56" : "0xc1a55";
    },
    async blockHash() {
      return REF.position.hash;
    },
    async events(q) {
      const all = events.filter((e) => e.blockNumber >= q.from && e.blockNumber <= q.to);
      const at = Number(q.continuation ?? "0");
      return { events: all.slice(at, at + 1), continuation: at + 1 < all.length ? `${at + 1}` : null } as never;
    },
  };
}

const read = (n: Node, search?: StarknetCursor): Promise<StarknetStatus> => exactStarknet.status(REF, node(n), { ...Q, ...(search === undefined ? {} : { search }) });
const searchOf = (a: StarknetStatus): StarknetCursor | undefined => ("search" in a ? a.search : undefined);

describe("an act found below the final mark", () => {
  // The payer's copy landed at 1058, past the first copy's Execute Before, which block 1050, the final one, has reached.
  const act = { block: 1058n, mark: "ACCEPTED_ON_L2" as const, before: 1000n };
  const found = { final: [1050n, 1n], latest: [1060n, 20n], act } as Node;

  it("is carried by the search position and read again by every later call, so a node behind it answers no failed", async () => {
    const first = await read(found);
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: TX, search: { from: 800n, held: true, acts: [{ transaction: TX, block: 1058n }] } });
    const behind = await read({ ...found, latest: [1055n, 10n] }, searchOf(first));
    expect(behind).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { from: 1051n, acts: [{ transaction: TX, block: 1058n }] } });
    expect(await read({ final: [1070n, 200n], latest: [1080n, 300n], act: { ...act, mark: "ACCEPTED_ON_L1" } }, searchOf(behind))).toMatchObject({ state: "settled", transaction: TX });
  });

  it("is carried no more once a final block past it shows that a reorganisation dropped it", async () => {
    const dropped = await read({ final: [1070n, 200n], latest: [1080n, 300n] }, searchOf(await read(found)));
    expect(dropped).toEqual({ state: "failed", reason: "instrument-unused", finality: "ACCEPTED_ON_L1", through: 1070n, foreign: [] });
  });

  it("is carried from a call whose later read failed", async () => {
    const reader = node(found);
    const failing = { ...reader, head: async () => Promise.reject(new Error("rate limited")) };
    const first = await exactStarknet.status({ ...REF, transaction: TX }, failing, Q);
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", search: { from: 800n, acts: [{ transaction: TX, block: 1058n }] } });
  });
});

it("a failed answer states the newest block accepted on L1 as through: a copy can still land in a block above it", async () => {
  expect(await read({ final: [1050n, 0n], latest: [1060n, 20n] })).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1050n });
});

it("a payment is not read failed once the payer's account has moved to a class that keeps its used nonces elsewhere", async () => {
  const landed = { final: [1070n, 900n], latest: [1080n, 1000n], act: { block: 1055n, mark: "ACCEPTED_ON_L1" } } as Node;
  expect(await read(landed)).toMatchObject({ state: "settled", transaction: TX });
  expect(await read({ ...landed, replaced: true })).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
});

// The end a search is read to holds `failed` and nothing else: what lands above it later is found.
it("a retry that lands after a read held failed back is found by a later call with that read's search position", async () => {
  const held = await read({ final: [1050n, 1n], latest: [1060n, 20n], noClass: true }, FROM_ISSUE);
  expect(held).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
  const act = { block: 1075n, mark: "ACCEPTED_ON_L1" as const, before: 1000n };
  expect(await read({ final: [1080n, 200n], latest: [1090n, 300n], act }, searchOf(held))).toMatchObject({ state: "settled", transaction: TX });
});

it("another sale's search position is unparseable, the payer, the payee, the asset and the position at issue the same", async () => {
  const first = await read({ final: [1050n, -600n], latest: [1060n, -500n] }, FROM_ISSUE);
  const search = searchOf(first)!;
  // The other sale's H, its nonce H's low 250 bits; the payer's retry of this one, a minute later; and this one with no
  // position at issue.
  const h = `0x${"1b".repeat(32)}`;
  const others = [
    { ...REF, h, nonce: `0x${(BigInt(h) & (2n ** 250n - 1n)).toString(16)}` },
    { ...REF, settleBy: REF.settleBy + 60 },
    { ...REF, position: undefined },
  ];
  for (const ref of others) {
    const lapsed = node({ final: [1070n, 900n], latest: [1080n, 1000n] });
    expect(await exactStarknet.status(ref, lapsed, { ...Q, search })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  }
  expect(await exactStarknet.status(REF, node({ final: [1070n, 900n], latest: [1080n, 1000n] }), { ...Q, search })).toMatchObject({ state: "failed" });
});

// A call that read the nonce consumed and found no transaction yet names no act, but its position holds the block it read
// the nonce consumed at: through a node behind that block the payment would read `failed`.
describe("a nonce read consumed, its transaction not yet found", () => {
  const others = Array(12).fill(1040n) as bigint[];
  const held = { state: "pending", reason: "search-incomplete", rangeLeft: false };

  it("is not read failed through a node behind the final block it was read consumed at", async () => {
    const first = await read({ final: [1070n, 200n], latest: [1080n, 300n], act: { block: 1058n, mark: "ACCEPTED_ON_L1", before: 1000n }, others });
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { to: 1070n, continuation: "8" } });
    const behind = await read({ final: [1050n, 1n], latest: [1055n, 10n] }, searchOf(first));
    expect(behind).toMatchObject({ ...held, search: searchOf(first)! });
  });

  it("is not read failed through a node behind the newest block it was read consumed at, until a final block past it shows it unconsumed", async () => {
    const first = await read({ final: [1050n, 1n], latest: [1060n, 20n], act: { block: 1058n, mark: "ACCEPTED_ON_L2", before: 1000n }, others });
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { to: 1060n, below: true } });
    const behind = await read({ final: [1050n, 1n], latest: [1055n, 10n] }, searchOf(first));
    expect(behind).toMatchObject({ ...held, search: searchOf(first)! });
    expect(await read({ final: [1060n, 100n], latest: [1070n, 200n] }, searchOf(behind))).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1060n });
  });
});

describe("the search position never passes a block that is not final", () => {
  const others = [...Array(12).fill(1040n), ...Array(12).fill(1059n)] as bigint[];
  const early = { final: [1050n, -600n], latest: [1060n, -500n] } as Node;
  const landed = { final: [2000n, 900n], latest: [2020n, 1000n], act: { block: 1055n, mark: "ACCEPTED_ON_L1" } } as Node;
  /** The calls a caller makes until one answers other than a search with range left. */
  async function until(n: Node, search: StarknetCursor | undefined): Promise<StarknetStatus> {
    for (let i = 0; i < 10; i++) {
      const a = await read(n, search);
      if (a.state !== "pending" || !a.rangeLeft) return a;
      search = searchOf(a) ?? search;
    }
    throw new Error("no call ended the search");
  }

  it("an act that a reorganisation moved below the blocks read is found, the nonce read valid in between", async () => {
    const first = await read({ ...early, act: { block: 1060n, mark: "ACCEPTED_ON_L2" }, others });
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { from: 800n, to: 1060n, below: true } });
    // The nonce read valid at both blocks, the final one before the block it was read consumed at: it stays consumed.
    const reorganised = await read(early, searchOf(first));
    expect(reorganised).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { from: 800n, to: 1060n, below: true } });
    expect(await until(landed, searchOf(reorganised))).toMatchObject({ state: "settled", transaction: TX });
  });

  it("an act that a reorganisation moved below the blocks read is found, the nonce read consumed in between", async () => {
    const first = await read({ ...early, act: { block: 1060n, mark: "ACCEPTED_ON_L2" }, others });
    const moved = { ...early, act: { block: 1055n, mark: "ACCEPTED_ON_L2" as const } };
    // The listing begun before the reorganisation ends without it, and begins again at its first block.
    const ended = await read(moved, searchOf(first));
    expect(ended).toMatchObject({ state: "pending", reason: "search-incomplete", search: { payment: V.S5.payment, from: 800n, held: true } });
    expect(await until(moved, searchOf(ended))).toMatchObject({ state: "pending", reason: "below-mark", transaction: TX });
    expect(await until({ ...landed, others }, searchOf(first))).toMatchObject({ state: "settled", transaction: TX });
  });

  it("a candidate whose receipt a node behind the one that listed it gives as PRE_CONFIRMED is read again by the next call", async () => {
    const at = { ...early, act: { block: 1042n, mark: "PRE_CONFIRMED" as const }, others: [1040n] };
    const first = await read(at);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { continuation: "1", skip: 0 } });
    expect(await read({ ...at, act: { ...at.act, mark: "ACCEPTED_ON_L1" } }, searchOf(first))).toMatchObject({ state: "settled", transaction: TX });
  });
});
