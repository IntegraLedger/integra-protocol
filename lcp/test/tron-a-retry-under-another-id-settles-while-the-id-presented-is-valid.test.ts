// The payer's retry under H at another transaction id, landed while the id presented is still valid (the profile
// x402-exact-tron-lcp-trc20-memo, rule 8, Absence and the history and The search for H; read-status rules 7, 15 and 22).
// The id is the SHA-256 of the raw data the owner signed, so a transaction the payer signs again over H has another id,
// which only the search for H meets. The read made that search only before a failed: an id neither lookup found, before
// its lapse, was answered instrument-live with no block read, though the retry had landed and settled the sale; an id
// whose solidified lookup named no time made none; and a payment presented found at the head alone, asked at
// solidified, was answered below-mark beside a retry already solidified. A lookup by id is no read of the id's state,
// and the search proves no absence, so an id not found is never answered instrument-live.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hash } from "../src/core.js";
import { exactTronMemo, type TronInfo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const AFTER = 86542790n;
const SOLID = 86542795n;
const HEAD = 86542797n;
// One millisecond before the presented transaction's lapse, two slots past its signed expiration: the id is still valid.
const NOW = 1790300729999n;
const RETRY_AT = 86542793n;
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
/** V5's transaction the payer signed again over H to payTo, under another id. */
const RETRY: string = V.V5.transactions.resigned;
/** The receipt of the payment presented as V4's head lookup finds it, its Transfer log to payTo. */
const PRESENTED_LOGS: TronInfo["logs"] = V.V4.status[1].head.logs;
const RETRY_LOGS: TronInfo["logs"] = V.V5.status[1].receipts.resigned.logs;

/**
 * A node whose blocks after the position given hold the retry, where `retry` is set, and the payment presented at the
 * head, where `presentedAt` is; whose lookup of the id presented finds nothing at the solidified level, naming its
 * latest block's time, or none where `solidTime` is null, or, where `revertedAt` is, finds it there in that block with
 * the receipt result `REVERT`; and that records each range asked.
 */
function node(o: { retry: boolean; solidTime?: bigint | null; presentedAt?: bigint; revertedAt?: bigint }): { reader: TronReader; asked: string[]; retryId: Promise<string> } {
  const retryId = hash(bytes(RETRY));
  const blocks = new Map<bigint, string[]>();
  if (o.retry) blocks.set(RETRY_AT, [RETRY]);
  if (o.presentedAt !== undefined) blocks.set(o.presentedAt, [REF.raw]);
  const top = { solid: SOLID, head: HEAD };
  const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: blocks.get(n) ?? [] });
  const asked: string[] = [];
  const reader: TronReader = {
    network: REF.network,
    info: async (txid, level) => {
      if (txid === REF.txid) {
        if (o.revertedAt !== undefined) return { blockNumber: o.revertedAt, result: "REVERT", logs: [] };
        if (o.presentedAt !== undefined && level === "head") return { blockNumber: o.presentedAt, result: "SUCCESS", logs: PRESENTED_LOGS };
        return { notFound: true, timestamp: level === "solid" && o.solidTime !== undefined ? o.solidTime : NOW };
      }
      if (o.retry && txid === (await retryId)) return { blockNumber: RETRY_AT, result: "SUCCESS", logs: RETRY_LOGS };
      return { notFound: true, timestamp: NOW };
    },
    transaction: async () => null,
    now: async (level: TronLevel) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
    blocks: async (start, end, level) => {
      asked.push(`${level} ${start}`);
      const out = [];
      for (let n = start; n < end && n <= top[level]; n++) out.push(block(n));
      return { head: top[level], blocks: out };
    },
    block: async (n, level) => ({ block: n <= top[level] ? block(n) : null }),
  };
  return { reader, asked, retryId };
}

const Q = { act: "payment", finality: "solidified" } as const;
/** The reference with the position at issue its option states: block `AFTER` and its `blockID`, with no 0x. */
const AT: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };

/** The answer the rules give where the search meets the retry at the solidified level: settled on it, presented no. */
async function settledOnRetry(retryId: string) {
  return {
    state: "settled",
    transaction: retryId,
    position: RETRY_AT.toString(),
    finality: "solidified",
    moved: [{ asset: REF.asset, amount: "10000", to: "0x41209693bc6afc0c5328ba36faf03c514ef312287c", transaction: retryId, place: 0 }],
    signer: REF.payer,
    authority: "Permission_id 0",
    presented: "no",
    foreign: [],
  };
}

describe("the payer's retry under another Tron transaction id, while the id presented is valid", () => {
  it("is found by the search and settles the read, where neither lookup finds the id presented", async () => {
    const { reader, asked, retryId } = node({ retry: true });
    const got = await exactTronMemo.status(AT, reader, Q);
    // The exercise: the search asked for the blocks after the position given.
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    expect(plain(got)).toEqual(await settledOnRetry(await retryId));
  });

  it("with none in the range, answers absence-unproven at the search's position, never instrument-live", async () => {
    const { reader, asked } = node({ retry: false });
    const got = await exactTronMemo.status(AT, reader, Q);
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    // The id is counted unconsumed only by the lookups and the search, which prove no absence (read-status rule 22).
    expect(plain(got)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { number: SOLID.toString(), blockId: blockId(SOLID) },
      foreign: [],
    });
  });

  it("is found by the search where the solidified lookup names no time and reads no value", async () => {
    const { reader, asked, retryId } = node({ retry: true, solidTime: null });
    const got = await exactTronMemo.status(AT, reader, Q);
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    expect(plain(got)).toEqual(await settledOnRetry(await retryId));
  });

  // The read ran no search where the transaction under the id presented lay at or before the position given, relying on
  // before-position being decided first; an act the search finds now decides first, wherever the transaction under the
  // id lies (read-status rule 16).
  it("is found by the search where the id presented is found at the position given with a failed result, and settles the read", async () => {
    const { reader, asked, retryId } = node({ retry: true, revertedAt: AFTER });
    const got = await exactTronMemo.status(AT, reader, Q);
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    expect(plain(got)).toEqual(await settledOnRetry(await retryId));
  });

  it("settles on the retry solidified where the payment presented is found at the head alone, asked at solidified", async () => {
    const { reader, asked, retryId } = node({ retry: true, presentedAt: HEAD });
    const got = await exactTronMemo.status(AT, reader, Q);
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    // Of the acts found, the one at the finality asked for: the retry (read-status rule 15).
    expect(plain(got)).toEqual(await settledOnRetry(await retryId));
  });
});

// The position the search starts from is the position at issue the reference states, which `reference` takes from the
// option the payment answers as the seller issued it (read-status rule 4). `tronStatus` took it from the query its
// caller passed, `query.after`, so a caller could start the search past the retry, or give a start where the option
// states none. A caller that still writes `after` into its query changes nothing now: the read follows the reference.
describe("the retry, where the caller writes after into its query", () => {
  /** A query as a caller that still writes `after` into it passes it at run time. */
  const withAfter = (after: bigint) => ({ ...Q, after }) as typeof Q;

  it("is found by the search from the position the reference states, not from the query's, past the retry", async () => {
    const { reader, asked, retryId } = node({ retry: true });
    const got = await exactTronMemo.status(AT, reader, withAfter(RETRY_AT));
    // The exercise: the search asked for the blocks after the reference's position, the retry's block among them.
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    expect(plain(got)).toEqual(await settledOnRetry(await retryId));
  });

  it("is not searched for where the reference states no position, whatever after the query carries", async () => {
    const { reader, asked } = node({ retry: true });
    const got = await exactTronMemo.status(REF, reader, withAfter(AFTER));
    // The exercise: no block was read, so no search was made (read-status rule 18).
    expect(asked).toEqual([]);
    expect(plain(got)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });
});
