// A search position held inside a nonce's fallback carries `found`, the origin's transaction at that nonce that a page
// of the block read before held (the profile's rule 13), and the next call reads it again. That read was made after
// the block's remaining pages, so a read of it that the node rejected was held at the page those reads reached:
// `pending`, `search-incomplete`, the search counted as moved on, for one call more. And a `found` the API answered it
// does not know was taken as read and dropped from the position, so it was never read again: the search was held at
// the block's last page with no transaction at the nonce, `history-gap` at every call from there, the act lost for
// good. read-status rule 19: a read of a carried item that fails, where the position given holds it, ends the search
// at the position the call began from, however far the search moved on elsewhere, and the answer is `unreadable` by
// that read's reason unless what was read decides it. The carried transaction is now read first, before the pages; a
// read of it that fails, rejected, out of form or not known (`history-gap`), ends the search at the position given,
// which still carries it, and the next call reads it again.
//
// The ledger is the vector file's M4b (constructed, never recorded). The payer's presented transaction L, at nonce 0,
// aborts. The payer's retry, a transfer carrying H to the payee at nonce 1, lands first in block 9021840, at Bitcoin
// finality, beside 100 transactions of another origin; the API's lookup by origin and nonce leaves the retry out, so
// the search finds it through the fallback, by reading that block's pages of 50. The retry is the act asked about.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { stacksStatus, type StacksQuery, type StacksReader, type StacksRef } from "../src/stacks.js";
import { load, withBigints } from "./mpp-fixtures.js";
import { ledgerReader, type LedgerTx } from "./stacks-ledger.js";

const V = load("mpp-charge-usdc-stacks.json");
const F = V.fixed;
const L = V.M4b.L;
const RETRY = `0x${"7e".repeat(32)}` as const;
const BLOCK = 9021840n;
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
const retry = tx({ txid: RETRY, sender: { address: L.sender.address, nonce: "1" }, blockHeight: BLOCK.toString(), raw: null });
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
 * The ledger's reader, whose lookup by origin and nonce leaves the retry out, as an index that omits an entry does.
 * `pages`: the node serves the block's first page of 50 a call and rejects the next, as a rate limit makes it.
 * `retry`: the node's answer for the retry's own read by its id: rejected, or not known, as a member of the API behind
 * it answers. `asked` records each read of a transaction, by its id, and each page of a block, by its offset, in order.
 */
function reader(node: { pages?: "first"; retry?: "rejected" | "unknown" }, asked: string[]): StacksReader {
  const r = ledgerReader({ network: F.network, txs: [aborted, retry, ...crowd], tipHeight: BigInt(V.M4b.tipHeight), finalThrough: BigInt(V.M4b.finalThrough) });
  const byNonce = r.byNonce.bind(r);
  const inBlock = r.inBlock.bind(r);
  const transaction = r.transaction.bind(r);
  r.byNonce = async (p, n) => (n === 1n ? [] : byNonce(p, n));
  r.inBlock = async (h, offset) => {
    asked.push(`page ${offset}`);
    if (node.pages === "first" && offset >= 50) throw new ReaderError("transport", "rate limited");
    return inBlock(h, offset);
  };
  r.transaction = async (txid) => {
    asked.push(`transaction ${txid.toLowerCase()}`);
    if (txid.toLowerCase() === RETRY && node.retry === "rejected") throw new ReaderError("transport", "rate limited");
    if (txid.toLowerCase() === RETRY && node.retry === "unknown") return { notFound: true as const };
    return transaction(txid);
  };
  return r;
}

describe("the origin's transaction a search position carries as `found`, whose read fails", () => {
  it.each([
    ["rejects it", "rejected", "transport"],
    ["answers it does not know it", "unknown", "history-gap"],
  ] as const)("a node that %s: the search ends where the call began, keeping it, and the next call settles on it", async (_, fault, reason) => {
    const answers: unknown[] = [];
    const asked: string[][] = [];
    let query: StacksQuery = Q;
    for (const node of [{ pages: "first" as const }, { retry: fault }, {}]) {
      const log: string[] = [];
      const a = await stacksStatus(ref, reader(node, log), query);
      answers.push(withBigints(a));
      asked.push(log);
      // The caller keeps the position it holds where an answer gives none.
      if (a.state === "pending" && a.search !== undefined) query = { ...Q, search: a.search };
    }
    const position = { from: "0", nonce: "1", low: BLOCK.toString(), high: BLOCK.toString(), page: 1, found: RETRY, end: { nonce: "1", height: "9021900" } };
    expect(answers).toEqual([
      // The first call read the block's first page, which holds the retry, and the node rejected the second.
      { state: "pending", reason: "search-incomplete", search: position, rangeLeft: true, foreign: [] },
      // The second call's read of the retry failed where the position given holds it: nothing was read past where the
      // call began, and nothing read decides, so the answer is unreadable by that read's reason.
      { state: "unreadable", reason, foreign: [] },
      expect.objectContaining({ state: "settled", transaction: RETRY, position: BLOCK.toString(), finality: "bitcoin" }),
    ]);
    // The exercise: the first call read page 0 and was refused page 1; the second read the carried retry, before any
    // page of the block; the third read it again, from the position the first gave.
    const [one = [], two = [], three = []] = asked;
    expect(one).toEqual(expect.arrayContaining(["page 0", "page 50", `transaction ${RETRY}`]));
    expect(two).toContain(`transaction ${RETRY}`);
    expect(two.filter((c) => c.startsWith("page "))).toEqual([]);
    expect(three.indexOf(`transaction ${RETRY}`)).toBeGreaterThan(-1);
    expect(three.indexOf(`transaction ${RETRY}`)).toBeLessThan(three.indexOf("page 50"));
  });
});
