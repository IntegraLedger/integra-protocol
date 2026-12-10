// The origin's nonce at the tip is the bound of the Stacks search for H: the search reads every nonce through it. Read
// from the API's nonce route with no block named, it was whatever the member that answered had indexed: a member
// behind the payer's retry answered the nonce before it, and an index that left the retry out answered the same, so
// the search stopped short of the retry and answered failed for a payment that had landed and was final. The nonce is
// now the node's own read of the account in the state of the tip block, named by its index block hash, which a node
// that does not hold that block refuses.
//
// The ledger is the vector file's M4b (constructed, never recorded). The payer's presented transaction L, at nonce 0,
// aborts, or lands with a memo that is not H; the payer then retries, a transfer carrying H to the payee at nonce 1,
// block 9021840, at Bitcoin finality. That retry is the act asked about.
import { describe, expect, it } from "vitest";
import { stacksStatus, type StacksQuery, type StacksReader, type StacksRef } from "../src/stacks.js";
import { load } from "./mpp-fixtures.js";
import { indexBlockHash, ledgerReader, type LedgerTx } from "./stacks-ledger.js";

const V = load("mpp-charge-usdc-stacks.json");
const F = V.fixed;
const L = V.M4b.L;
const RETRY = `0x${"7e".repeat(32)}`;
const RETRY_BLOCK = 9021840n;
/** A memo argument `(some <32 bytes>)` that is not H. */
const NOT_H = "0x0a0200000020a52d159f262b2c6ddb724a61840befc36eb30c88877a4030b65cbe86298449c9";

/** M4b's L as the vector file writes it: its numbers as decimal strings, its bytes by the vector's name. */
interface VectorTx {
  readonly sender: { readonly address: string; readonly nonce: string };
  readonly blockHeight: string;
  readonly raw: string | null;
  readonly call: { readonly contractId: string; readonly functionName: string; readonly args: readonly string[] };
  readonly events: readonly (Record<string, unknown> & { readonly amount: string })[];
}

function tx(over: Partial<VectorTx> & Record<string, unknown>, memo?: string): LedgerTx {
  const t: VectorTx & Record<string, unknown> = { ...(L as VectorTx), ...over };
  const call = memo === undefined ? t.call : { ...t.call, args: [...t.call.args.slice(0, 3), memo] };
  return {
    ...t,
    call,
    mined: true,
    sender: { address: t.sender.address, nonce: BigInt(t.sender.nonce) },
    blockHeight: BigInt(t.blockHeight),
    transfer: null,
    events: t.events.map((e) => ({ ...e, amount: BigInt(e.amount) })),
    raw: t.raw === "M4" ? Buffer.from((V.M4.wireHex as string).slice(2), "hex") : null,
  } as unknown as LedgerTx;
}

const aborted = tx({ status: "abort_by_response", events: [] });
const otherMemo = tx({}, NOT_H);
const retry = tx({ txid: RETRY, sender: { address: L.sender.address, nonce: "1" }, blockHeight: RETRY_BLOCK.toString(), raw: null });

const ref: StacksRef & { h: `0x${string}` } = { ...V.M4.expectReference, payee: F.request.recipient, h: F.H };
const Q: StacksQuery = { act: "payment", finality: "bitcoin" };

/**
 * The ledger's reader. `lag`: a member behind the retry's block, which answers the nonce route at its own tip (the
 * nonce before the retry) and holds no block from the retry's on, so it refuses the node's account read at the tip
 * block. `hole`: an index that leaves the retry out of every listing and of the nonce route, at every height, the
 * node's state whole. `listing-hole`: the lookup and the block's page leave the retry out, the nonce route whole.
 */
function reader(first: LedgerTx, mode: "whole" | "lag" | "hole" | "listing-hole"): StacksReader & { calls: string[] } {
  const r = ledgerReader({ network: F.network, txs: [first, retry], tipHeight: BigInt(V.M4b.tipHeight), finalThrough: BigInt(V.M4b.finalThrough) });
  if (mode === "whole") return r;
  const lastNonce = r.lastNonce.bind(r);
  const byNonce = r.byNonce.bind(r);
  const inBlock = r.inBlock.bind(r);
  // Each answer a mode changes is recorded among the reader's calls, as the ledger's own are.
  const asked = (name: string): void => void r.calls.push(name);
  const behindRetry = async (p: string, h?: bigint) => {
    if (h !== undefined && h < RETRY_BLOCK) return lastNonce(p, h);
    asked("lastNonce");
    return { nonce: 0n };
  };
  if (mode === "lag") {
    r.lastNonce = behindRetry;
    r.accountNonce = async () => (asked("accountNonce"), { unknownTip: true as const });
  }
  if (mode === "hole") r.lastNonce = behindRetry;
  if (mode === "hole" || mode === "listing-hole") {
    r.byNonce = async (p, n) => (n === 1n ? (asked("byNonce"), []) : byNonce(p, n));
    r.inBlock = async (h, o) => (h === RETRY_BLOCK ? (asked("inBlock"), { results: [], total: 0 }) : inBlock(h, o));
  }
  return r;
}

const brief = (a: { state: string; reason?: string }) => [a.state, a.reason];

describe("usdc/stacks: the payer's retry carrying H at the next nonce, read through an API that leaves it out", () => {
  for (const [name, first, reason] of [
    ["L aborted", aborted, "transaction-failed"],
    ["L consumed by a memo not H", otherMemo, "instrument-consumed"],
  ] as const) {
    it(`${name}: a whole API settles on the retry, and without the retry the answer is failed, ${reason}`, async () => {
      const whole = await stacksStatus(ref, reader(first, "whole"), Q);
      expect(whole).toMatchObject({ state: "settled", transaction: RETRY });
      const without = ledgerReader({ network: F.network, txs: [first], tipHeight: BigInt(V.M4b.tipHeight), finalThrough: BigInt(V.M4b.finalThrough) });
      expect(brief(await stacksStatus(ref, without, Q))).toEqual(["failed", reason]);
    });

    it(`${name}, a member behind the retry's block: never failed`, async () => {
      const r = reader(first, "lag");
      const a = await stacksStatus(ref, r, Q);
      // The read asked for the origin's nonce at the tip, by one route or the other.
      expect(r.calls.some((c) => c === "accountNonce" || c === "lastNonce")).toBe(true);
      expect(a.state).not.toBe("failed");
      // The same, under a challenge stating block 9021800 as its position at issue.
      const position = { number: 9021800n, hash: indexBlockHash(9021800n) };
      const after = await stacksStatus({ ...ref, position }, reader(first, "lag"), Q);
      expect(after.state).not.toBe("failed");
    });

    it(`${name}, an index that leaves the retry out of every listing and of the nonce route: never failed`, async () => {
      const r = reader(first, "hole");
      const a = await stacksStatus(ref, r, Q);
      expect(r.calls.some((c) => c === "accountNonce" || c === "lastNonce")).toBe(true);
      expect(a.state).not.toBe("failed");
      // The node's state names nonce 1 taken, which no listing finds: the search is held there, not read whole.
      expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 1n } });
    });

    it(`${name}, a hole in the listings only, the nonce route whole: the search is held at the retry's nonce`, async () => {
      const r = reader(first, "listing-hole");
      const a = await stacksStatus(ref, r, Q);
      expect(r.calls).toContain("inBlock");
      expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", search: { nonce: 1n } });
    });
  }
});
