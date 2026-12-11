// The Stacks read from a position at issue, and its search's fixed end. The search started at the nonce the API's nonce
// route answered for the position's height, an index's answer that proves nothing, so a sale that stated a position read
// `pending`, `absence-unproven`, for ever once its payment failed; and no read held the position's hash to the chain.
// It starts at the nonce the Stacks node reads for the origin in the state of the block that hash names, which proves
// where the search starts and that the block is one the node holds (read-status rules 4 and 25). Its end followed the
// tip at every call, so an origin that takes nonces as fast as the node serves them outran it; it is fixed at the tip of
// the call that first read the signed nonce consumed.
//
// The position is the Stacks testnet's block 1250191, as api.testnet.hiro.so (stacks-blockchain-api 9.10.2) answered it
// on 2026-12-11: its `index_block_hash`, for which GET /v2/accounts/<principal>?proof=0&tip=<hash> answered 200 with the
// account's nonce in that block's state, and its `hash`, the block's own, for which it answered 404, "Chain tip
// '34f985637e7cebd8b713a9428ba1e303d4cae182dfcbc102011f9554bb4b7546' not found". The same request with the hash's `0x`
// answered from the latest block. The ledger above it is the vector file's M4b, constructed.
import { describe, expect, it } from "vitest";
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
  r.accountNonce = async (p, hash) => (hash === BLOCK_HASH ? { unknownTip: true } : account(p, hash === INDEX_BLOCK_HASH ? indexBlockHash(ISSUED) : hash));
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
    // No nonce the origin took at or before the position is read.
    expect(r.nonces).toEqual([3n, 4n]);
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

describe("usdc/stacks status: the search's fixed end", () => {
  /** The origin's transactions at nonces 4 to `to`, one a block from the aborted transfer's on. */
  const busy = (to: number): LedgerTx[] => Array.from({ length: to - 3 }, (_, i) => filler(4 + i, { blockHeight: (9021840 + i).toString() }));

  it("is the last nonce taken at the tip of the call that first read the signed nonce consumed: a search the origin outruns ends there, failed through that tip", async () => {
    const answers: StacksStatus[] = [];
    let search: StacksCursor | undefined;
    for (let call = 0; call < 6; call++) {
      // Between two calls the origin takes 40 nonces, more than the 32 a call reads.
      const tip = TIP + 100n * BigInt(call);
      const a = await stacksStatus(ref(3n, INDEX_BLOCK_HASH), reader([...before, aborted, ...busy(43 + 40 * call)], tip), { ...Q, ...(search === undefined ? {} : { search }) });
      answers.push(a);
      if (a.state !== "pending") break;
      search = a.search;
    }
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { from: 3n, nonce: 36n, end: { nonce: 43n, height: TIP } } });
    expect(answers[1]).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: L.txid, through: TIP });
    expect(answers).toHaveLength(2);
  });

  it("is unparseable below the signed nonce, which no read of this payment fixed there", async () => {
    const search: StacksCursor = { from: 3n, nonce: 4n, end: { nonce: 3n, height: TIP } };
    expect(await stacksStatus(ref(5n, INDEX_BLOCK_HASH), reader([...before, aborted, ...busy(43)]), { ...Q, search })).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });

  it("a node whose tip is below it does not hold the range it bounds: history-gap, never failed", async () => {
    const search: StacksCursor = { from: 3n, nonce: 36n, end: { nonce: 43n, height: TIP } };
    expect(await stacksStatus(ref(3n, INDEX_BLOCK_HASH), reader([...before, aborted, ...busy(43)], TIP - 1n), { ...Q, search })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });
});
