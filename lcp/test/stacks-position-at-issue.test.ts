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
import { indexBlockHash, ledgerReader, type LedgerTx } from "./stacks-ledger.js";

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
    expect(await stacksStatus(ref(3n, INDEX_BLOCK_HASH), r, Q)).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: L.txid, through: TIP });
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
    expect(searchOf(answers[0])).toMatchObject({ nonce: 36n, again: 4n, acts: [RETRY] });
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
    const unknown = ledgerAt(txs, BASE + 80n, BASE + 80n);
    unknown.transaction = async () => ({ notFound: true });
    expect(await stacksStatus(issued(3n), unknown, { ...Q, search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("one a reorganisation returned to the mempool is no act, and its nonce is read again before any failure", async () => {
    const search = searchOf((await polled(issued(3n), [ledgerAt(txs, BASE + 60n, BASE + 4n)]))[0]);
    // Its nonce is now a transaction of the payer's that carries no H.
    const replaced: LedgerTx[] = [...txs.map((t) => (t.txid === RETRY ? filler(4, block(BASE + 5n)) : t)), { mined: false, txid: RETRY, status: "pending" }];
    const later = () => ledgerAt(replaced, BASE + 80n, BASE + 80n);
    const answers = await polled(issued(3n), [later(), later(), later()], { ...Q, search });
    expect(answers[0]!.state).toBe("pending");
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-consumed", through: BASE + 60n });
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
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 36n, again: 4n, end: BASE + 50n } });
    // Read to its end, but for the nonces passed below the mark, more than one call reads: only a later tip lets it end.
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
    expect(answers[0]).toMatchObject({ state: "pending", search: { nonce: 36n, end: BASE + 40n } });
    expect(answers[1]).toMatchObject({ state: "settled", transaction: RETRY });
  });

  it("a range with few such nonces is read again by the next call, and proves absence once one call reads them all", async () => {
    const chain = [...before, filler(3, block(ISSUED + 10n)), ...Array.from({ length: 36 }, (_, i) => filler(4 + i, block(BASE + BigInt(i))))];
    // Nonces 4 to 24 are final, 25 to 39 are not.
    const now = () => ledgerAt(chain, BASE + 60n, BASE + 20n);
    const answers = await polled(issued(3n), [now(), now(), now()]);
    expect(answers[0]).toMatchObject({ search: { nonce: 36n, again: 25n } });
    expect(answers[1]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { nonce: 25n } });
    expect(answers[2]).toMatchObject({ state: "failed", reason: "instrument-consumed", through: BASE + 60n });
  });
});

describe("usdc/stacks status: the search's fixed end", () => {
  /** The origin's transactions at nonces 4 to `to`, one a block from the aborted transfer's on. */
  const busy = (to: number): LedgerTx[] => Array.from({ length: to - 3 }, (_, i) => filler(4 + i, block(9021840n + BigInt(i))));

  it("is the tip of the call that first read the signed nonce's transaction final: a search the origin outruns ends there, failed through it", async () => {
    // Between two calls the origin takes 40 nonces, more than the 32 a call reads.
    const answers = await polled(issued(3n), [0n, 1n, 2n, 3n].map((call) => ledgerAt([...before, aborted, ...busy(43 + 60 * Number(call))], TIP + 100n * call, TIP + 100n * call)));
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { from: 3n, nonce: 36n, end: TIP } });
    expect(answers[1]).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: L.txid, through: TIP });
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
    const search: StacksCursor = { for: V.M4.expectReference.signed, from: 3n, nonce: 36n, end: TIP };
    expect(await stacksStatus(issued(3n), ledgerAt([...before, aborted, ...busy(43)], TIP - 1n, TIP - 1n), { ...Q, search })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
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
  const signed = V.M4.expectReference.signed as `0x${string}`;
  const good = { for: signed, from: 3n, nonce: 5n } as const;
  it.each<[string, unknown]>([
    ["another payment's, of the same origin and start", { ...good, for: `0x${"11".repeat(32)}` }],
    ["one whose search started at another nonce", { ...good, from: 2n }],
    ["one whose start is above its nonce", { ...good, nonce: 2n }],
    ["one whose end is no height", { ...good, end: { nonce: 4n, height: TIP } }],
    ["one whose end is below the block of the signed nonce's transaction", { ...good, end: 9021831n }],
    ["one whose lowest nonce to read again is at its nonce", { ...good, again: 5n }],
    ["one whose acts are no transaction ids", { ...good, acts: ["0x1"] }],
  ])("%s: unparseable", async (_case, search) => {
    const r = ledgerAt([...before, aborted, filler(4, block(9021840n))], TIP, TIP);
    expect(await stacksStatus(issued(3n), r, { ...Q, search: search as StacksCursor })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("control: of this payment's search, read on", async () => {
    const r = ledgerAt([...before, aborted, filler(4, block(9021840n))], TIP, TIP);
    expect(await stacksStatus(issued(3n), r, { ...Q, search: { ...good, end: TIP } })).toMatchObject({ state: "failed", through: TIP });
  });
});
