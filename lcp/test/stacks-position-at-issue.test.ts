// The Stacks read from a position at issue, and its search's fixed end. The search started at the nonce the API's nonce
// route answered for the position's height, an index's answer that proves nothing, so a sale that stated a position read
// `pending`, `absence-unproven`, for ever once its payment failed; and no read held the position's hash to the chain.
// It starts at the nonce the Stacks node reads for the origin in the state of the block that hash names, which proves
// where the search starts and that the block is one the node holds (read-status rules 4 and 25). Its end followed the
// tip at every call, so an origin that takes nonces as fast as the node serves them outran it; it is fixed at the tip of
// the call that first read the transaction at the signed nonce at Bitcoin finality.
//
// The position is the Stacks testnet's block 1250191, as api.testnet.hiro.so (stacks-blockchain-api 9.10.2) answered it
// on 2026-12-11: its `index_block_hash`, for which GET /v2/accounts/<principal>?proof=0&tip=<hash> answered 200 with the
// account's nonce in that block's state, and its `hash`, the block's own, for which it answered 404, "Chain tip
// '34f985637e7cebd8b713a9428ba1e303d4cae182dfcbc102011f9554bb4b7546' not found". The same request with the hash's `0x`
// answered from the latest block. The ledger above it is the vector file's M4b, constructed.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stacksStatus, type StacksCursor, type StacksQuery, type StacksReader, type StacksRef, type StacksStatus } from "../src/stacks.js";
import { load } from "./mpp-fixtures.js";
import { indexBlockHash, ledgerReader, positionOf, type LedgerTx } from "./stacks-ledger.js";

const V = load("mpp-charge-usdc-stacks.json");
const F = V.fixed;
const L = V.M4b.L;
const ISSUED = 1250191n;
const INDEX_BLOCK_HASH = "0xebfb85872f347b8697f7668ae62a9eb86c2636e42bf9a11997c2c13c5243b8c9";
const BLOCK_HASH = "0x34f985637e7cebd8b713a9428ba1e303d4cae182dfcbc102011f9554bb4b7546";
const TIP = BigInt(V.M4b.tipHeight);
const Q: StacksQuery = { act: "payment", finality: "bitcoin" };

/** M4b's L with members changed, as the ledger's reader takes it. */
function tx(over: Record<string, unknown>): LedgerTx {
  const t = { ...L, ...over };
  return {
    ...t,
    mined: true,
    sender: { address: t.sender.address, nonce: BigInt(t.sender.nonce) },
    blockHeight: BigInt(t.blockHeight),
    transfer: null,
    events: t.events.map((e: { amount: string }) => ({ ...e, amount: BigInt(e.amount) })),
    raw: null,
  } as LedgerTx;
}
const at = (nonce: number | bigint, txid: string, over: Record<string, unknown> = {}): LedgerTx => tx({ txid, sender: { address: L.sender.address, nonce: nonce.toString() }, ...over });
/** A transaction of the origin's that carries no H and moves nothing. */
const filler = (nonce: number | bigint, over: Record<string, unknown> = {}): LedgerTx =>
  at(nonce, `0x${nonce.toString(16).padStart(64, "e")}`, { call: { ...L.call, functionName: "ping", args: ["0x09"] }, events: [], ...over });

/** The ledger's reader, its node holding block 1250191 under its index block hash, and no block under its own hash. */
function reader(txs: readonly LedgerTx[], tip = TIP): StacksReader & { calls: string[]; nonces: bigint[] } {
  const r = Object.assign(ledgerReader({ network: F.network, txs: [...txs], tipHeight: tip, finalThrough: tip }), { nonces: [] as bigint[] });
  const account = r.accountNonce.bind(r);
  const byNonce = r.byNonce.bind(r);
  r.accountNonce = async (p, hash) =>
    `0x${hash}` === BLOCK_HASH ? { unknownTip: true } : account(p, `0x${hash}` === INDEX_BLOCK_HASH ? indexBlockHash(ISSUED).slice(2) : hash);
  r.byNonce = async (p, n) => (r.nonces.push(n), byNonce(p, n));
  return r;
}

const ref = (nonce: bigint, hash: `0x${string}`): StacksRef & { h: `0x${string}` } => {
  const { transaction: _, ...keys } = V.M4.expectReference;
  return { ...keys, nonce: nonce.toString(), payee: F.request.recipient, h: F.H, position: { number: ISSUED, hash } };
};
/** The payer's presented transfer at nonce 3, aborted, after three transactions it made before the position. */
const before = [0, 1, 2].map((n) => filler(n, { blockHeight: (ISSUED - 5n).toString() }));
const aborted = at(3, L.txid, { status: "abort_by_response", events: [] });
const retry = at(4, `0x${"7e".repeat(32)}`, { blockHeight: "9021840" });
const mismatch = { state: "unreadable", reason: "position-mismatch", foreign: [] };

describe("usdc/stacks status from a position at issue", () => {
  it("starts at the nonce the node reads in the state of the position's block, and proves absence from there", async () => {
    const r = reader([...before, aborted, filler(4)]);
    expect(await stacksStatus(ref(3n, INDEX_BLOCK_HASH), r, Q)).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: L.txid, through: BigInt(L.blockHeight) });
    // Of the nonces the origin took before the position, the last alone is read, to show that it lies there.
    expect(r.nonces).toEqual([3n, 2n, 4n]);
  });

  it("from a hash the node holds no block of: position-mismatch, never failed, and an act it finds under another nonce settles", async () => {
    expect(await stacksStatus(ref(3n, BLOCK_HASH), reader([...before, aborted, filler(4)]), Q)).toEqual(mismatch);
    expect(await stacksStatus(ref(3n, BLOCK_HASH), reader([...before, aborted, retry]), Q)).toMatchObject({ state: "settled", transaction: retry.txid });
  });

  it("a consumer at or before the position is before-position, the search from the position proving absence", async () => {
    const taken = at(2, L.txid, { status: "abort_by_response", events: [], blockHeight: (ISSUED - 5n).toString() });
    expect(await stacksStatus(ref(2n, INDEX_BLOCK_HASH), reader([before[0]!, before[1]!, taken, filler(3)]), Q)).toMatchObject({
      state: "failed",
      reason: "before-position",
      transaction: L.txid,
    });
  });
});

/** The ledger as it stands at `tip`, every block at or below `final` at Bitcoin finality; `failing`, a nonce its lookup rejects. */
function ledgerAt(txs: readonly LedgerTx[], tip: bigint, final: bigint, failing?: bigint): StacksReader & { nonces: bigint[] } {
  const r = Object.assign(ledgerReader({ network: F.network, txs: [...txs], tipHeight: tip, finalThrough: final }), { nonces: [] as bigint[] });
  const byNonce = r.byNonce.bind(r);
  r.byNonce = async (p, n) => {
    r.nonces.push(n);
    if (n === failing) throw new ReaderError("transport", "rate limited");
    return byNonce(p, n);
  };
  return r;
}
/** The reference at the issue block of the constructed ledger, its presented payment at `nonce`. */
const issued = (nonce: bigint, hash = indexBlockHash(ISSUED), number = ISSUED) => ({ ...ref(nonce, hash), position: { number, hash } });
const block = (height: bigint): { blockHeight: string } => ({ blockHeight: height.toString() });
const BASE = 9021830n;
const RETRY: `0x${string}` = `0x${"7e".repeat(32)}`;
/** The payer's transfer carrying H to the payee: its retry of the presented payment. */
const act = (nonce: number, height: bigint): LedgerTx => at(nonce, RETRY, block(height));
/** The answers of the calls `calls` makes in turn, each given the position the one before it answered, to the first that is not pending. */
async function polled(keys: ReturnType<typeof issued>, calls: readonly StacksReader[], query: StacksQuery = Q): Promise<StacksStatus[]> {
  const answers: StacksStatus[] = [];
  let search: StacksCursor | undefined;
  for (const r of calls) {
    const a = await stacksStatus(keys, r, { ...query, ...(search === undefined ? {} : { search }) });
    answers.push(a);
    if (a.state !== "pending") break;
    if (a.search !== undefined) search = a.search;
  }
  return answers;
}
const searchOf = (a: StacksStatus | undefined): StacksCursor => {
  if (a?.state !== "pending" || a.search === undefined) throw new Error(`no search position: ${JSON.stringify(a?.state)}`);
  return a.search;
};

// An act found at a nonce the search passed, below the final mark: a call that ended past it answered `below-mark`
// naming it, at a position past it that did not carry it, and the next call, never reading that nonce again, answered
// `failed` for a payment on the chain.
describe("usdc/stacks status: an act found below the final mark is in every later call's answer", () => {
  // Nonce 3, the payment presented, is another transaction of the payer's, final; nonce 4 its retry, in a block, and
  // not yet final; then 40 more nonces, past the 32 one call reads.
  const txs = [
    ...before,
    filler(3, block(BASE)),
    act(4, BASE + 5n),
    ...Array.from({ length: 40 }, (_, i) => filler(5 + i, block(BASE + 6n + BigInt(i)))),
  ];

  it("the call that resumes past it names it still, below-mark, and settles on it once it is final", async () => {
    const notFinal = () => ledgerAt(txs, BASE + 60n, BASE + 4n);
    const answers = await polled(issued(3n), [notFinal(), notFinal(), notFinal(), ledgerAt(txs, BASE + 80n, BASE + 80n)]);
    expect(answers.slice(0, 3)).toMatchObject(Array(3).fill({ state: "pending", reason: "below-mark", transaction: RETRY }));
    expect(searchOf(answers[0])).toMatchObject({ nonce: 36n, again: 4n, to: 44n, acts: [{ transaction: RETRY, block: BASE + 5n }] });
    expect(answers[3]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("so does the call after one a read ended, in a range of three nonces", async () => {
    const few = [...before, filler(3, block(BASE)), act(4, BASE + 5n), filler(5, block(BASE + 6n))];
    const answers = await polled(issued(3n), [ledgerAt(few, BASE + 20n, BASE + 4n, 5n), ledgerAt(few, BASE + 30n, BASE + 30n)]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY });
    expect(answers[1]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("is read before anything else, a read of it that fails ending the call where it began", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(txs, BASE + 60n, BASE + 4n)]))[0]);
    const unread = ledgerAt(txs, BASE + 80n, BASE + 80n);
    unread.transaction = async () => Promise.reject(new ReaderError("transport"));
    expect(await stacksStatus(issued(3n), unread, { ...Q, search })).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(unread.nonces).toEqual([]);
  });

  // A lookup that finds nothing is no proof the act is gone while the final mark has not passed the block it was seen in:
  // a node whose head is below that block answers the same. Past it, the act is dropped, and never holds the read for ever.
  it("one the node does not find is history-gap until the final mark passes its block, and then is dropped", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(txs, BASE + 60n, BASE + 4n)]))[0]);
    const gone = (tip: bigint, final: bigint): StacksReader => {
      const r = ledgerAt(txs.map((t) => (t.txid === RETRY ? filler(4, block(BASE + 5n)) : t)), tip, final);
      return r;
    };
    const gap = { state: "unreadable", reason: "history-gap", foreign: [] };
    expect(await stacksStatus(issued(3n), gone(BASE + 60n, BASE + 4n), { ...Q, search })).toEqual(gap);
    const dropped = await polled(issued(3n), [gone(BASE + 80n, BASE + 80n), gone(BASE + 80n, BASE + 80n), gone(BASE + 80n, BASE + 80n)], { ...Q, search });
    expect(dropped.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed" });
  });

  it("one a reorganisation returned to the mempool is no act, and its nonce is read again before any failure", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(txs, BASE + 60n, BASE + 4n)]))[0]);
    // Its nonce is now a transaction of the payer's that carries no H.
    const replaced: LedgerTx[] = [...txs.map((t) => (t.txid === RETRY ? filler(4, block(BASE + 5n)) : t)), { mined: false, txid: RETRY, status: "pending" }];
    const later = () => ledgerAt(replaced, BASE + 80n, BASE + 80n);
    const answers = await polled(issued(3n), [later(), later(), later()], { ...Q, search });
    expect(answers[0]!.state).toBe("pending");
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", through: BASE + 45n });
  });
});

// A Stacks block below Bitcoin finality can be replaced: a nonce the search passed there held another transaction at
// the next call, which the search never read again, and answered `failed` for a payment on the chain.
describe("usdc/stacks status: a nonce passed below the final mark is read again", () => {
  it("a transaction a reorganisation replaced with the payer's retry between two calls: never failed, then settled", async () => {
    const chain = (retried: boolean) => [
      ...before,
      filler(3, block(ISSUED + 10n)),
      retried ? act(4, BASE) : filler(4, block(BASE)),
      ...Array.from({ length: 40 }, (_, i) => filler(5 + i, block(BASE + 1n + BigInt(i)))),
    ];
    const after = () => ledgerAt(chain(true), BASE + 51n, BASE + 51n);
    const answers = await polled(issued(3n), [ledgerAt(chain(false), BASE + 50n, BASE - 5n), after(), after()]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 36n, again: 4n, end: { nonce: 44n, height: BASE + 50n } } });
    // Read to its end, but for the nonces passed below the mark: only a later tip, which makes them final, lets it end.
    expect(answers[1]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { nonce: 4n } });
    expect(answers[2]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("the lowest of them, in a range of more calls than two: never failed, then settled", async () => {
    // Nonce 4, passed by the first call, is the retry after it; the second call passes nonces of its own below the mark.
    const chain = (retried: boolean) => [
      ...before,
      filler(3, block(ISSUED + 10n)),
      retried ? act(4, BASE) : filler(4, block(BASE)),
      ...Array.from({ length: 80 }, (_, i) => filler(5 + i, block(BASE + 1n + BigInt(i)))),
    ];
    const open = () => ledgerAt(chain(true), BASE + 91n, BASE - 5n);
    const answers = await polled(issued(3n), [ledgerAt(chain(false), BASE + 90n, BASE - 5n), open(), open(), ledgerAt(chain(true), BASE + 200n, BASE + 200n)]);
    expect(answers.slice(0, 3)).toMatchObject([
      { search: { nonce: 36n, again: 4n } },
      { search: { nonce: 68n, again: 4n } },
      { state: "pending", reason: "search-incomplete", rangeLeft: false, search: { nonce: 4n } },
    ]);
    expect(answers[3]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("the payer's retry a reorganisation put at or below the fixed end, past the nonces taken there before: settled", async () => {
    const first = [...before, filler(3, block(ISSUED + 10n)), ...Array.from({ length: 33 }, (_, i) => filler(4 + i, block(BASE + BigInt(i))))];
    const answers = await polled(issued(3n), [
      ledgerAt(first, BASE + 40n, BASE + 40n),
      ledgerAt([...first, act(37, BASE + 39n)], BASE + 60n, BASE + 60n),
    ]);
    expect(answers[0]).toMatchObject({ state: "pending", search: { nonce: 36n, end: { nonce: 36n, height: BASE + 40n } } });
    expect(answers[1]).toMatchObject({ state: "settled", transaction: RETRY });
  });
});

describe("usdc/stacks status: the search's fixed end", () => {
  /** The origin's transactions at nonces 4 to `to`, one a block from the aborted transfer's on. */
  const busy = (to: number): LedgerTx[] => Array.from({ length: to - 3 }, (_, i) => filler(4 + i, block(9021840n + BigInt(i))));

  it("is the tip of the call that first read the signed nonce's transaction final: a search the origin outruns ends there, failed through a final block", async () => {
    // Between two calls the origin takes 40 nonces, more than the 32 a call reads.
    const answers = await polled(issued(3n), [0n, 1n, 2n, 3n].map((call) => ledgerAt([...before, aborted, ...busy(43 + 60 * Number(call))], TIP + 100n * call, TIP + 100n * call)));
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { from: 3n, nonce: 36n, end: { nonce: 43n, height: TIP } } });
    expect(answers[1]).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: L.txid, through: 9021879n });
    expect(answers).toHaveLength(2);
  });

  // The end was fixed where the signed nonce read consumed at the tip, whose block a reorganisation can replace and
  // after which the payer retries: a retry that landed two blocks later, read once all was final, was never searched for.
  it("is never fixed while the signed nonce's transaction is below the final mark: a retry that lands after settles", async () => {
    const chain = [...before, filler(3, block(ISSUED + 10n)), filler(4, block(ISSUED + 11n)), filler(5, block(BASE))];
    const answers = await polled(issued(5n), [
      ledgerAt(chain, BASE + 1n, BASE - 100n, 4n),
      ledgerAt([...chain, act(6, BASE + 3n)], BASE + 500n, BASE + 500n),
    ]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "below-mark" });
    expect(searchOf(answers[0])).not.toHaveProperty("end");
    expect(answers[1]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("is never fixed while the signed nonce is unconsumed", async () => {
    const chain = [...before, ...Array.from({ length: 40 }, (_, i) => filler(3 + i, block(BASE + BigInt(i))))];
    const a = await stacksStatus(issued(60n), ledgerAt(chain, BASE + 100n, BASE + 100n), Q);
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live", rangeLeft: true });
    expect(searchOf(a)).not.toHaveProperty("end");
  });

  it("a node whose tip is below it does not hold the range it bounds: history-gap, never failed", async () => {
    const search = positionOf(issued(3n), { from: 3n, nonce: 36n, end: { nonce: 43n, height: TIP } });
    expect(await stacksStatus(issued(3n), ledgerAt([...before, aborted, ...busy(43)], TIP - 1n, TIP - 1n), { ...Q, search })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });
});

// A `failed` stated the absence through the tip of the call that fixed the end, whose block a reorganisation could still
// replace. It comes only once every transaction the origin had made at that tip is final, and states a final block.
describe("usdc/stacks status: failed waits until the end is final", () => {
  const chain = [...before, filler(3, block(BASE)), filler(4, block(BASE + 5n)), filler(5, block(BASE + 9n))];

  it("a transaction of the origin's at the end below the final mark: pending, no range left; then failed through its block", async () => {
    const answers = await polled(issued(3n), [ledgerAt(chain, BASE + 20n, BASE + 5n), ledgerAt(chain, BASE + 30n, BASE + 8n), ledgerAt(chain, BASE + 40n, BASE + 9n)]);
    expect(answers.slice(0, 2)).toMatchObject(Array(2).fill({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { nonce: 5n, end: { nonce: 5n, height: BASE + 20n } } }));
    expect(answers[2]).toMatchObject({ state: "failed", reason: "instrument-consumed", through: BASE + 9n });
  });

  it("the origin's transactions after the end, below the final mark, hold nothing back", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(chain, BASE + 20n, BASE + 5n)]))[0]);
    const later = ledgerAt([...chain, ...Array.from({ length: 60 }, (_, i) => filler(6 + i, block(BASE + 25n)))], BASE + 30n, BASE + 9n);
    expect(await stacksStatus(issued(3n), later, { ...Q, search })).toMatchObject({ state: "failed", through: BASE + 9n });
  });

  it("the payer's retry after the end, which that call reads, settles or is named", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(chain, BASE + 20n, BASE + 5n)]))[0]);
    expect(await stacksStatus(issued(3n), ledgerAt([...chain, act(6, BASE + 25n)], BASE + 30n, BASE + 9n), { ...Q, search })).toMatchObject({
      state: "pending",
      reason: "below-mark",
      transaction: RETRY,
    });
  });

  // The call that names an act below the final mark gave no position where it read its range whole, so that the next,
  // of a node that had not reached the act's block, answered `failed`.
  it("the payer's retry after the end, named by a call that read its range whole: a node behind its block never answers failed", async () => {
    const fixed = searchOf((await polled(issued(3n), [ledgerAt(chain, BASE + 20n, BASE + 5n)]))[0]);
    const named = await stacksStatus(issued(3n), ledgerAt([...chain, act(6, BASE + 25n)], BASE + 30n, BASE + 9n), { ...Q, search: fixed });
    expect(named).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY, rangeLeft: false });
    const behind = await stacksStatus(issued(3n), ledgerAt(chain, BASE + 24n, BASE + 9n), { ...Q, search: searchOf(named) });
    expect(behind).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("the payer's retry named before any end was fixed, then gone: never failed until the final mark passes its block", async () => {
    const named = await stacksStatus(issued(3n), ledgerAt([...chain, act(6, BASE + 25n)], BASE + 30n, BASE - 1n), Q);
    expect(named).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY, rangeLeft: false });
    const search = searchOf(named);
    expect(await stacksStatus(issued(3n), ledgerAt(chain, BASE + 40n, BASE + 9n), { ...Q, search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(await stacksStatus(issued(3n), ledgerAt(chain, BASE + 60n, BASE + 30n), { ...Q, search })).toMatchObject({ state: "failed", through: BASE + 9n });
  });

  it("an origin that takes more nonces between two calls than one call reads: the search still reads again those below the end, and ends", async () => {
    // At the first call nonce 4 is below the final mark; every later call finds 40 nonces more.
    const run = (from: number, to: number, height: bigint) => Array.from({ length: to - from + 1 }, (_, i) => filler(from + i, block(height)));
    const taken = (call: number) => [...before, ...run(3, 3, BASE), ...run(4, 45, BASE + 9n), ...run(46, 45 + 40 * call, BASE + 25n)];
    const calls = Array.from({ length: 5 }, (_, call) => ledgerAt(taken(call), BASE + 30n, call === 0 ? BASE + 5n : BASE + 9n));
    const answers = await polled(issued(3n), calls);
    expect(answers[1]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { nonce: 4n, end: { nonce: 45n } } });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", through: BASE + 9n });
  });
});

// A search read to its end while something holds `failed` back read no further, so a retry that landed after the end was
// found by no later call that kept the search position.
describe("usdc/stacks status: while something holds failed back, the search goes on looking above its end", () => {
  const twice = (n: number): LedgerTx[] => [filler(n, block(BASE + 2n)), at(n, `0x${"b2".repeat(32)}`, { call: { ...L.call, functionName: "ping", args: ["0x09"] }, events: [], ...block(BASE + 2n) })];
  const run = (from: number, to: number, height: bigint) => Array.from({ length: to - from + 1 }, (_, i) => filler(from + i, block(height)));
  // Each with the next nonce the origin takes.
  const cases: [string, LedgerTx[], number][] = [
    ["two transactions that decide at one nonce, which it cannot decode", [...before, filler(3, block(BASE)), ...twice(4), filler(5, block(BASE + 3n))], 6],
    ["a nonce whose transaction no lookup finds", [...before, filler(3, block(BASE)), filler(5, block(BASE + 3n))], 6],
    ["a nonce whose transaction no lookup finds, past those one call reads", [...before, ...run(3, 35, BASE), ...run(37, 40, BASE + 2n)], 41],
  ];
  it.each(cases)("%s: the payer's retry after the end settles the next call", async (_case, chain, next) => {
    const held = ledgerAt(chain, BASE + 20n, BASE + 20n);
    const now = await polled(issued(3n), [held, held, held]);
    expect(now.map((a) => a.state)).not.toContain("failed");
    const kept = now.flatMap((a) => (a.state === "pending" && a.search !== undefined ? [a.search] : []));
    // After the end, and past the nonces one call reads.
    const landed = [...chain, ...run(next, next + 39, BASE + 25n), act(next + 40, BASE + 30n)];
    for (const search of [undefined, ...kept]) {
      const later = () => ledgerAt(landed, BASE + 60n, BASE + 60n);
      const answers = await polled(issued(3n), [later(), later(), later(), later()], { ...Q, ...(search === undefined ? {} : { search }) });
      expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: RETRY });
    }
  });
});

describe("usdc/stacks status: a start the chain does not bear out", () => {
  const landed = [...before, filler(3, block(BASE)), act(4, BASE + 5n)];
  const unpaid = [...before, filler(3, block(BASE)), filler(4, block(BASE + 5n))];
  /** Each case's reference and reader: the retry landed settles, and nothing landed is position-mismatch, never failed. */
  const cases: [string, ReturnType<typeof issued>, (r: StacksReader) => void][] = [
    [
      "the node's latest nonce, as one asked for a block by `0x` and its hash answers",
      issued(3n),
      (r) => {
        r.accountNonce = async () => ({ nonce: 5n });
      },
    ],
    [
      "a nonce past the one at the tip, as a node answers of a block on a fork",
      issued(3n, `0x${"ab".repeat(32)}`),
      (r) => {
        const read = r.accountNonce.bind(r);
        r.accountNonce = async (p, tip) => (tip.endsWith("ab".repeat(32)) ? { nonce: 8n } : read(p, tip));
      },
    ],
    ["the nonce at a later block than the position's number", issued(3n, indexBlockHash(BASE + 6n)), () => undefined],
    ["the nonce after the one presented, taken above the position's number", issued(3n, indexBlockHash(BASE + 1n)), () => undefined],
  ];
  it.each(cases)("%s: position-mismatch, and the act found settles", async (_case, keys, edit) => {
    for (const [txs, want] of [[landed, { state: "settled", transaction: RETRY }], [unpaid, mismatch]] as const) {
      const r = ledgerAt(txs, TIP, TIP);
      edit(r);
      expect(await stacksStatus(keys, r, Q)).toMatchObject(want);
    }
  });

  it("the nonce at a later block, the payment presented taken before the position: the transaction before the start shows it", async () => {
    // Nonce 2, presented, was taken at the position or before it; the start, 5, passes nonces 3 and 4, taken after it.
    const keys = issued(2n, indexBlockHash(BASE + 6n));
    expect(await stacksStatus(keys, ledgerAt(unpaid, TIP, TIP), Q)).toEqual(mismatch);
    expect(await stacksStatus(keys, ledgerAt(landed, TIP, TIP), Q)).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("a nonce past the one at the tip, the payment presented taken before the position: position-mismatch", async () => {
    const r = ledgerAt(unpaid, TIP, TIP);
    const read = r.accountNonce.bind(r);
    r.accountNonce = async (p, tip) => (tip.endsWith("ab".repeat(32)) ? { nonce: 8n } : read(p, tip));
    expect(await stacksStatus(issued(2n, `0x${"ab".repeat(32)}`), r, Q)).toEqual(mismatch);
  });

  it("whose nonce before no lookup finds proves nothing: absence-unproven, never failed", async () => {
    // Nonce 2 is one the account took as another origin's sponsor, which is no transaction of the origin's.
    const r = ledgerAt([before[0]!, before[1]!, filler(3, block(BASE))], TIP, TIP);
    const read = r.accountNonce.bind(r);
    r.accountNonce = async (p, tip) => (`0x${tip}` === indexBlockHash(ISSUED) ? { nonce: 3n } : read(p, tip));
    expect(await stacksStatus(issued(3n), r, Q)).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("under a hash the node holds no block of, the nonce route rejecting its read: position-mismatch all the same", async () => {
    const r = ledgerAt(unpaid, TIP, TIP);
    r.lastNonce = async () => Promise.reject(new ReaderError("transport"));
    expect(await stacksStatus(issued(3n, `0x${"ab".repeat(32)}`), r, Q)).toEqual(mismatch);
  });
});

describe("usdc/stacks status: the search position it takes", () => {
  const good = positionOf(issued(3n), { from: 3n, nonce: 5n, end: { nonce: 4n, height: TIP } });
  it.each<[string, unknown]>([
    ["another payment's, of the same origin and start", positionOf({ ...issued(3n), signed: `0x${"11".repeat(32)}` }, { from: 3n, nonce: 5n })],
    ["one of another H", positionOf({ ...issued(3n), h: `0x${"11".repeat(32)}` }, { from: 3n, nonce: 5n })],
    ["one of another position at issue", positionOf(issued(3n, indexBlockHash(ISSUED - 1n), ISSUED - 1n), { from: 3n, nonce: 5n })],
    ["one whose end a writer changed", { ...good, end: { nonce: 3n, height: TIP } }],
    ["one whose nonce a writer changed", { ...good, nonce: 4n }],
    ["one with no check", { ...good, check: undefined }],
    ["one whose search started at another nonce", positionOf(issued(3n), { from: 2n, nonce: 5n })],
    ["one whose start is above its nonce", positionOf(issued(3n), { from: 3n, nonce: 2n })],
    ["one whose end is no nonce and height", positionOf(issued(3n), { from: 3n, nonce: 5n, end: TIP as never })],
    ["one whose lowest nonce to read again is at its nonce", positionOf(issued(3n), { from: 3n, nonce: 5n, again: 5n, to: 5n })],
    ["one whose acts are no transaction ids", positionOf(issued(3n), { from: 3n, nonce: 5n, acts: [{ transaction: "0x1", block: TIP }] })],
  ])("%s: unparseable", async (_case, search) => {
    const r = ledgerAt([...before, aborted, filler(4, block(9021840n))], TIP, TIP);
    expect(await stacksStatus(issued(3n), r, { ...Q, search: search as StacksCursor })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("control: of this payment's search, read on", async () => {
    const r = ledgerAt([...before, aborted, filler(4, block(9021840n))], TIP, TIP);
    expect(await stacksStatus(issued(3n), r, { ...Q, search: good })).toMatchObject({ state: "failed" });
  });
});
