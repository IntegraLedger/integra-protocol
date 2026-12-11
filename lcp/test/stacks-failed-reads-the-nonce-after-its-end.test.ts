// A `failed` states as `through` the highest final block of the origin's transactions up to the search's end, and
// claims that no act asked about landed up to that block (read-status rule 25). The end is the last nonce the origin had
// taken at the tip of the call that fixed it, which need not be final: a reorganisation of blocks above Bitcoin
// finality can then put the origin's next nonce, the payer's retry carrying H among them, into the end nonce's own
// block, at or below `through`. The read counted the search whole once its loop was past the end, without reading the
// nonce after it, so a call that stopped there, at a read the node failed or at its bound of 32 nonces, answered
// `failed` over a block that holds the act. It now answers `failed` only where it read a nonce past the end in a block
// above `through`, every nonce between read, or where the tip shows no nonce taken past the end; otherwise `pending`,
// `search-incomplete`, at the nonce it stopped at, from which the next call finds the act.
//
// The ledgers are constructed. The presented payment signs nonce 3, which another transaction of the payer's, without
// H, takes in block 9021830, final at every call.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stacksStatus, type StacksCursor, type StacksQuery, type StacksRef, type StacksStatus } from "../src/stacks.js";
import { load } from "./mpp-fixtures.js";
import { indexBlockHash, ledgerReader, type LedgerTx } from "./stacks-ledger.js";

const V = load("mpp-charge-usdc-stacks.json");
const F = V.fixed;
const L = V.M4b.L;
const ISSUED = 1250191n;
const BASE = 9021830n;
const Q: StacksQuery = { act: "payment", finality: "bitcoin" };
/** The payer's retry, carrying H and paying the payee. */
const ACT = `0x${"7e".repeat(32)}`;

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
/** The origin's transaction at `nonce` in block `height`: L's, carrying H, with `txid`. */
const at = (nonce: number, txid: string, height: bigint): LedgerTx =>
  tx({ txid, sender: { address: L.sender.address, nonce: nonce.toString() }, blockHeight: height.toString() });
/** The origin's transaction at `nonce` in block `height` that carries no H and moves nothing. */
const filler = (nonce: number, height: bigint): LedgerTx =>
  tx({
    txid: `0x${nonce.toString(16).padStart(64, "e")}`,
    sender: { address: L.sender.address, nonce: nonce.toString() },
    blockHeight: height.toString(),
    call: { ...L.call, functionName: "ping", args: ["0x09"] },
    events: [],
  });
/** Nonces 0 to 2 before the position at issue, and nonce 3 taken in block BASE. */
const BEFORE = [0, 1, 2].map((n) => filler(n, ISSUED - 5n));
const TAKEN = filler(3, BASE);

const withPosition: StacksRef & { h: `0x${string}` } = (() => {
  const { transaction: _, ...keys } = V.M4.expectReference;
  return { ...keys, nonce: "3", payee: F.request.recipient, h: F.H, position: { number: ISSUED, hash: indexBlockHash(ISSUED) } };
})();
const noPosition = (() => {
  const { position: _, ...keys } = withPosition;
  return keys as StacksRef & { h: `0x${string}` };
})();

/** The node over `txs`, its tip `tip`, every block to `final` at Bitcoin finality; its lookup of each nonce in `fails` rejected. */
function node(txs: readonly LedgerTx[], tip: bigint, final: bigint, fails: readonly bigint[] = []) {
  const r = ledgerReader({ network: F.network, txs: [...txs], tipHeight: tip, finalThrough: final });
  const byNonce = r.byNonce.bind(r);
  r.byNonce = async (p, n) => {
    if (fails.includes(n)) throw new ReaderError("transport", "rate limited");
    return byNonce(p, n);
  };
  return r;
}

const searchOf = (a: StacksStatus): StacksCursor => {
  if (a.state !== "pending" || a.search === undefined) throw new Error(`no search position: ${a.state}`);
  return a.search;
};
const SETTLED = { state: "settled", transaction: ACT, finality: "bitcoin", position: BASE + 6n };

/**
 * Call 1's chain: nonces 4 to 8 in blocks BASE+1 to BASE+5, none final, the tip BASE+10, so the end is nonce 8. After a
 * reorganisation, nonce 8 is in block BASE+6, and the retry at nonce 9 lands in BASE+6 too; every block is final.
 */
const ONE = [...BEFORE, TAKEN, ...[4, 5, 6, 7, 8].map((n) => filler(n, BASE + BigInt(n - 3)))];
const TWO = [...BEFORE, TAKEN, ...[4, 5, 6, 7].map((n) => filler(n, BASE + BigInt(n - 3))), filler(8, BASE + 6n), at(9, ACT, BASE + 6n)];

describe("mpp/charge/usdc/stacks: a failed reads the nonce after its end", () => {
  it("the end fixed, then a reorganisation puts the retry beside the end nonce, and the read of nonce 9 fails once: never failed", async () => {
    const first = await stacksStatus(withPosition, node(ONE, BASE + 10n, BASE), Q);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { from: 3n, nonce: 4n, end: { nonce: 8n, height: BASE + 10n } } });
    // Control: with no failed read, the call finds the retry.
    expect(await stacksStatus(withPosition, node(TWO, BASE + 100n, BASE + 100n), { ...Q, search: searchOf(first) })).toMatchObject(SETTLED);
    const second = await stacksStatus(withPosition, node(TWO, BASE + 100n, BASE + 100n, [9n]), { ...Q, search: searchOf(first) });
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { nonce: 9n } });
    expect(await stacksStatus(withPosition, node(TWO, BASE + 101n, BASE + 101n), { ...Q, search: searchOf(second) })).toMatchObject(SETTLED);
  });

  it("the same with no position at issue, the search from nonce 0: never failed", async () => {
    const first = await stacksStatus(noPosition, node(ONE, BASE + 10n, BASE), Q);
    expect(first).toMatchObject({ state: "pending", search: { end: { nonce: 8n } } });
    const second = await stacksStatus(noPosition, node(TWO, BASE + 100n, BASE + 100n, [9n]), { ...Q, search: searchOf(first) });
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 9n } });
    expect(await stacksStatus(noPosition, node(TWO, BASE + 101n, BASE + 101n), { ...Q, search: searchOf(second) })).toMatchObject(SETTLED);
  });

  it("the call's bound of 32 nonces stops it at the nonce after the end, on a healthy node: never failed", async () => {
    // Nonces 4 to 35 in blocks BASE+1 to BASE+32, none final at call 1, whose tip BASE+40 makes nonce 35 the end. After
    // a reorganisation nonce 35 is in BASE+33, and the retry at nonce 36 lands there too.
    const one = [...BEFORE, TAKEN, ...Array.from({ length: 32 }, (_, i) => filler(4 + i, BASE + 1n + BigInt(i)))];
    const two = [...BEFORE, TAKEN, ...Array.from({ length: 31 }, (_, i) => filler(4 + i, BASE + 1n + BigInt(i))), filler(35, BASE + 33n), at(36, ACT, BASE + 33n)];
    const first = await stacksStatus(withPosition, node(one, BASE + 40n, BASE), Q);
    expect(first).toMatchObject({ state: "pending", search: { end: { nonce: 35n } } });
    const second = await stacksStatus(withPosition, node(two, BASE + 100n, BASE + 100n), { ...Q, search: searchOf(first) });
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 36n } });
    expect(await stacksStatus(withPosition, node(two, BASE + 101n, BASE + 101n), { ...Q, search: searchOf(second) })).toMatchObject({
      state: "settled",
      transaction: ACT,
      position: BASE + 33n,
    });
  });

  it("the same, the node naming nonce 9 taken but no lookup finding its transaction: never failed", async () => {
    // The lookup by origin and nonce answers nothing for nonce 9, and the block its fallback finds the nonce passing in
    // lists no transaction at it, as an index that leaves an entry out does.
    const hiding = (tip: bigint) => {
      const r = ledgerReader({ network: F.network, txs: [...TWO], tipHeight: tip, finalThrough: tip, byNonce: new Map([[9n, []]]) });
      const inBlock = r.inBlock.bind(r);
      r.inBlock = async (height, offset) => {
        const page = await inBlock(height, offset);
        return "results" in page ? { ...page, results: page.results.filter((t) => t.txid !== ACT) } : page;
      };
      return r;
    };
    const first = await stacksStatus(withPosition, node(ONE, BASE + 10n, BASE), Q);
    const second = await stacksStatus(withPosition, hiding(BASE + 100n), { ...Q, search: searchOf(first) });
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 9n } });
    expect(await stacksStatus(withPosition, node(TWO, BASE + 101n, BASE + 101n), { ...Q, search: searchOf(second) })).toMatchObject(SETTLED);
  });

  it("control: the nonce after the end read in a block above through, a transaction without H: failed", async () => {
    // No reorganisation: nonce 8 stays in BASE+5, and the origin's next transaction, at nonce 9, lands in BASE+20.
    const later = [...ONE, filler(9, BASE + 20n)];
    const first = await stacksStatus(withPosition, node(ONE, BASE + 10n, BASE), Q);
    expect(await stacksStatus(withPosition, node(later, BASE + 100n, BASE + 100n), { ...Q, search: searchOf(first) })).toMatchObject({
      state: "failed",
      reason: "instrument-consumed",
      transaction: TAKEN.txid,
      through: BASE + 5n,
    });
  });
});
