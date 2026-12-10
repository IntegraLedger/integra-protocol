// On a wallet that is not W5 the read makes no list: the lookup by the request's body hash is its search, read whole only
// where the block the index states it holds through is at or past the latest head (profile x402-exact-tvm, rule 6).
// While the index trails the head, that search is not whole, but the next call makes the same lookup and reads no more:
// only a later state of the index moves it on. The answer stated range left, so a caller read again at once, and went
// on doing so for as long as the index trailed (read-status rules 13 and 19); it states none.
import { describe, expect, it } from "vitest";
import { exactTvm } from "../src/tvm.js";
import { ledgerReader, TVM_REF } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;

describe("a wallet that is not W5, the index behind the latest head", () => {
  it("answers search-incomplete with no range left where the lookup by the request's body hash finds nothing", async () => {
    // The index states the blocks it holds through 500, whose time is 30 seconds before the latest head's.
    const reader = ledgerReader({
      head: VU - 100,
      indexed: { first: 1n, last: 500n, utime: VU - 130 },
      wallet: { status: "active", code: "other", seqno: 0 },
      txs: [],
    });
    const answer = { state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] };
    expect(await exactTvm.status(REF, reader, { act: "payment", finality: "finalized", after: 400n })).toEqual(answer);
    expect(await exactTvm.status(REF, reader, { act: "payment", finality: "finalized" })).toEqual(answer);
  });
});
