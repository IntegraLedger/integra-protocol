// x402-exact-sui.md, rules 12, 13 and 15, and read-status rules 22 and 25: no read shows a Sui digest's state. The
// lookup by the digest is answered by the endpoint's index, which an endpoint that has not reached the transaction, or
// one that left it out, answers as absent alike, so an absent digest is counted unconsumed only by that lookup and by
// the search for H, which prove no absence. While the digest's epoch bound had not passed, the read answered such a
// digest `pending`, `instrument-live` and made no search: an act of the payer's carrying H that landed, under the
// digest presented or another, read as a payment that can still land.
//
// The ledger is x402-exact-sui.json's: the presented digest of V4's reference, bound to epoch 1234, read at epoch 1234
// with its lookup answering no transaction; and R2, the payer's act signed again over H under another digest, paying
// the payee at checkpoint 8, which the sender's page lists or, from an endpoint that left it out, does not. Each case
// asserts its answer and that the read asked for the sender's transactions from the position V4's reference states.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactSui, type SuiReader, type SuiRef } from "../src/sui.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-sui.json", import.meta.url), "utf8"));
const POSITION = BigInt(V.V4.ref.position.number);
const REF = { ...V.V4.ref, h: V.V4.ref.h as `0x${string}`, position: { number: POSITION, hash: V.V4.ref.position.hash } } as SuiRef & {
  h: `0x${string}`;
};
const QUERY = { act: "payment", finality: "final" } as const;
const R2 = V.search.R2 as { transactionBase64: string; digest: string };
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
/** R2 as the sender's page lists it: succeeded at checkpoint 8, paying the payee 10,000 MIST from the sender. */
const LISTED = {
  transactionBcs: bytesOf(R2.transactionBase64),
  status: "SUCCESS" as const,
  checkpoint: 8n,
  balanceChanges: [
    { owner: REF.payee, coinType: "0x2::sui::SUI", amount: 10000n },
    { owner: REF.sender, coinType: "0x2::sui::SUI", amount: -10000n },
  ],
  digest: R2.digest,
};
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

/**
 * The endpoint at epoch 1234, the presented digest's bound, holding transactions from checkpoint 0 and stating the
 * sender filter's range to checkpoint 9: its lookup of the presented digest answers no transaction, and its one page of
 * the sender's transactions lists R2, or, where `omit` is set, leaves it out. `searches` records the checkpoint each
 * page was asked after.
 */
function endpoint(omit: boolean): SuiReader & { searches: bigint[] } {
  const searches: bigint[] = [];
  return {
    network: REF.network,
    searches,
    async read() {
      return { tx: null, epoch: 1234n, firstCheckpoint: 0n, searchRange: { first: 0n, last: 9n, epoch: 1234n } };
    },
    async checkpointDigest(n: bigint) {
      return V.V4.checkpoints[n.toString()] ?? null;
    },
    async search(_sender: string, after: bigint) {
      searches.push(after);
      return { transactions: omit ? [] : [LISTED], hasNextPage: false, endCursor: null };
    },
  } as SuiReader & { searches: bigint[] };
}

describe("a Sui payment whose presented digest the endpoint answers absent, its epoch bound not passed", () => {
  it("the page lists R2, the payer's act carrying H under another digest: settled on it, never instrument-live", async () => {
    const r = endpoint(false);
    const a = plain(await exactSui.status(REF, r, QUERY));
    expect(a.reason).not.toBe("instrument-live");
    expect(a).toMatchObject({ state: "settled", transaction: R2.digest, position: "8", presented: "no" });
    expect(r.searches).toEqual([POSITION]);
  });

  it("the page leaves R2 out: absence-unproven at the range's last checkpoint, never instrument-live", async () => {
    const r = endpoint(true);
    const a = plain(await exactSui.status(REF, r, QUERY));
    expect(a.reason).not.toBe("instrument-live");
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { checkpoint: "9", issued: V.V4.ref.position }, rangeLeft: false, foreign: [] });
    expect(r.searches).toEqual([POSITION]);
  });
});
