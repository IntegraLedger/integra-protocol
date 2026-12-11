// A search position held inside a nonce's fallback carries the range the bisection narrowed to, one block, the page of
// it reached, and `found`, the origin's transaction at that nonce a page of the block held (the profile's rule 13). The
// next call reads `found` first. Where the API now answers that it no longer decides at the nonce, as a reorganisation
// that moves it off the canonical chain makes it, the read carried it no further and read the rest of the same block's
// pages: it found nothing at the nonce there, and held the search at that block's last page, `history-gap`, the next
// call reading that page again, so that every call from there answered `unreadable`, `history-gap`, at a block the
// nonce no longer passes at, while the payer's transaction at that nonce had landed again in another block. The
// payment can land again, in another block or not yet: the read now finds that nonce's transaction again as it would
// with no position inside the nonce, by the lookup by origin and nonce, then the fallback's bisection from the
// search's low to the tip and a read of the block where the nonce now passes.
//
// The ledger is the vector file's M4b (constructed, never recorded). The payer's presented transaction L, at nonce 0,
// aborts. The payer's retry, a transfer carrying H to the payee at nonce 1, lands first in block 9021840 beside 100
// transactions of another origin; the API's lookup by origin and nonce leaves nonce 1 out, so the search finds the
// retry through the fallback, by reading that block's pages of 50, and the node serves one page a call. Then a
// reorganisation moves the retry off the canonical chain, and the payer's transaction at nonce 1 lands again, signed
// again under another id, in block 9021843, at Bitcoin finality.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stacksStatus, type StacksQuery, type StacksReader, type StacksRef } from "../src/stacks.js";
import { load, withBigints } from "./mpp-fixtures.js";
import { ledgerReader, type LedgerTx } from "./stacks-ledger.js";

const V = load("mpp-charge-usdc-stacks.json");
const F = V.fixed;
const L = V.M4b.L;
const RETRY = `0x${"7e".repeat(32)}` as const;
const LANDED_AGAIN = `0x${"7f".repeat(32)}` as const;
const BLOCK = 9021840n;
const AGAIN_AT = 9021843n;
/** The other origin whose 100 transactions share the retry's block, as the vector file's crowd rows name it. */
const CROWD = "ST3AZN3BSQYJ5VWMNG92N88Z4G9498VYSHDZD9EK";

/** M4b's L as the vector file writes it: its numbers as decimal strings, its bytes by the vector's name. */
interface VectorTx {
  readonly sender: { readonly address: string; readonly nonce: string };
  readonly blockHeight: string;
  readonly raw: string | null;
  readonly call: { readonly contractId: string; readonly functionName: string; readonly args: readonly string[] };
  readonly events: readonly (Record<string, unknown> & { readonly amount: string })[];
}

function tx(over: Partial<VectorTx> & Record<string, unknown>): LedgerTx {
  const t: VectorTx & Record<string, unknown> = { ...(L as VectorTx), ...over };
  return {
    ...t,
    mined: true,
    sender: { address: t.sender.address, nonce: BigInt(t.sender.nonce) },
    blockHeight: BigInt(t.blockHeight),
    transfer: null,
    events: t.events.map((e) => ({ ...e, amount: BigInt(e.amount) })),
    raw: t.raw === "M4" ? Buffer.from((V.M4.wireHex as string).slice(2), "hex") : null,
  } as unknown as LedgerTx;
}

const aborted = tx({ status: "abort_by_response", events: [] });
const retryAt = (canonical: boolean) =>
  tx({ txid: RETRY, canonical, sender: { address: L.sender.address, nonce: "1" }, blockHeight: BLOCK.toString(), raw: null });
const landedAgain = tx({ txid: LANDED_AGAIN, sender: { address: L.sender.address, nonce: "1" }, blockHeight: AGAIN_AT.toString(), raw: null });
const crowd = Array.from({ length: 100 }, (_, n) =>
  tx({
    txid: `0x${n.toString(16).padStart(64, "c")}`,
    sender: { address: CROWD, nonce: String(n) },
    blockHeight: BLOCK.toString(),
    call: { contractId: L.call.contractId, functionName: "ping", args: ["0x09"] },
    events: [],
    raw: null,
  }),
);

const ref: StacksRef & { h: `0x${string}` } = { ...V.M4.expectReference, payee: F.request.recipient, h: F.H };
const Q: StacksQuery = { act: "payment", finality: "bitcoin" };

/**
 * The ledger's reader, whose lookup by origin and nonce leaves nonce 1 out, as an index that omits an entry does.
 * `reorganised`: the retry is off the canonical chain, and the payer's transaction at nonce 1 landed again in block
 * 9021843. `pages`: the node serves a block's first page of 50 a call and rejects the next, as a rate limit makes it.
 * `asked` records each lookup by origin and nonce, each read of the origin's nonce at a height, each read of a
 * transaction by its id, and each page of a block by its height and offset, in order.
 */
function reader(node: { reorganised?: true; pages?: "first" }, asked: string[]): StacksReader {
  const txs = node.reorganised ? [aborted, retryAt(false), landedAgain, ...crowd] : [aborted, retryAt(true), ...crowd];
  const r = ledgerReader({ network: F.network, txs, tipHeight: BigInt(V.M4b.tipHeight), finalThrough: BigInt(V.M4b.finalThrough) });
  const byNonce = r.byNonce.bind(r);
  const lastNonce = r.lastNonce.bind(r);
  const inBlock = r.inBlock.bind(r);
  const transaction = r.transaction.bind(r);
  r.byNonce = async (p, n) => {
    asked.push(`byNonce ${n}`);
    return n === 1n ? [] : byNonce(p, n);
  };
  r.lastNonce = async (p, h) => {
    asked.push(`lastNonce ${h}`);
    return lastNonce(p, h);
  };
  r.inBlock = async (h, offset) => {
    asked.push(`page ${h} ${offset}`);
    if (node.pages === "first" && offset >= 50) throw new ReaderError("transport", "rate limited");
    return inBlock(h, offset);
  };
  r.transaction = async (txid) => {
    asked.push(`transaction ${txid.toLowerCase()}`);
    return transaction(txid);
  };
  return r;
}

describe("the origin's transaction a search position carries as `found`, which a reorganisation moved off the canonical chain", () => {
  it("the nonce's lookup is made again, and the read finds the transaction where it landed again", async () => {
    const log: string[] = [];
    const first = await stacksStatus(ref, reader({ pages: "first" }, log), Q);
    // The first call read the block's first page, which holds the retry, and the node rejected the second.
    const position = { from: "0", nonce: "1", low: BLOCK.toString(), high: BLOCK.toString(), page: 1, found: RETRY, end: { nonce: "1", height: "9021900" } };
    expect(withBigints(first)).toEqual({ state: "pending", reason: "search-incomplete", search: position, rangeLeft: true, foreign: [] });
    expect(log).toEqual(expect.arrayContaining([`page ${BLOCK} 0`, `page ${BLOCK} 50`, `transaction ${RETRY}`]));
    if (first.state !== "pending" || first.search === undefined) throw new Error("no search position");

    // Two calls more from the position the first gave, after the reorganisation, the node serving every read.
    let query: StacksQuery = { ...Q, search: first.search };
    const answers: unknown[] = [];
    const asked: string[][] = [];
    for (let call = 0; call < 2; call++) {
      const calls: string[] = [];
      const a = await stacksStatus(ref, reader({ reorganised: true }, calls), query);
      answers.push(withBigints(a));
      asked.push(calls);
      // The caller keeps the position it holds where an answer gives none.
      if (a.state === "pending" && a.search !== undefined) query = { ...Q, search: a.search };
    }
    const settled = expect.objectContaining({ state: "settled", transaction: LANDED_AGAIN, position: AGAIN_AT.toString(), finality: "bitcoin" });
    expect(answers).toEqual([settled, settled]);

    // The exercise: the second call read the carried retry first, found it off the canonical chain, and made the
    // nonce's lookup again: by origin and nonce, then the bisection from height 1 to the tip, and the pages of the
    // block where nonce 1 now passes, never the rest of the block it no longer passes at.
    const [two = []] = asked;
    const retryRead = two.indexOf(`transaction ${RETRY}`);
    expect(retryRead).toBeGreaterThan(-1);
    expect(two.indexOf("byNonce 1")).toBeGreaterThan(retryRead);
    expect(two.indexOf(`lastNonce ${V.M4b.tipHeight}`)).toBeGreaterThan(two.indexOf("byNonce 1"));
    expect(two).toContain(`page ${AGAIN_AT} 0`);
    expect(two).toContain(`transaction ${LANDED_AGAIN}`);
    expect(two.filter((c) => c.startsWith(`page ${BLOCK} `))).toEqual([]);
  });
});
