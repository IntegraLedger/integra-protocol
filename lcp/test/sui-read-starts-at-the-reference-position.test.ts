// read-status rule 4 and x402-exact-sui.md, rule 13: the read of a Sui payment starts from the position at issue its
// reference states, which `reference` takes from the option the payment answers, as the seller issued it. `status` took
// its start from the query's `after`, which its caller chose apart from the offer: a caller could start the search for H
// past the act, or start one the offer never stated. The query takes no position now, and an `after` a caller still
// writes into it at run time is not read: the read follows the reference.
//
// The ledger is x402-exact-sui.json's: V4's reference, its digest absent, read at epoch 1235 from an endpoint that holds
// transactions from checkpoint 0 and states the sender filter's range to checkpoint 9, its one page empty. Each case
// asserts the checkpoint each page of the search was asked after, and the answer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactSui, type SuiReader, type SuiRef } from "../src/sui.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-sui.json", import.meta.url), "utf8"));
const { network, payee, sender, digest, untilEpoch, h } = V.V4.ref as Record<string, string>;
/** V4's reference with no position, in the read's own form. */
const UNSTATED = { network, payee, sender, digest, untilEpoch, h } as SuiRef & { h: `0x${string}` };
/** The digest of checkpoint 5, the one V4's reference states: Sui testnet's own (the vector file's V4.checkpoints). */
const DIGEST: string = V.V4.checkpoints["5"];
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

/** The endpoint: the digest absent, history from checkpoint 0, the sender range to checkpoint 9, one empty page. */
function endpoint(): SuiReader & { searches: bigint[] } {
  const searches: bigint[] = [];
  return {
    network: network as SuiReader["network"],
    searches,
    async read() {
      return { tx: null, epoch: 1235n, firstCheckpoint: 0n, searchRange: { first: 0n, last: 9n, epoch: 1235n } };
    },
    async checkpointDigest(n: bigint) {
      return V.V4.checkpoints[n.toString()] ?? null;
    },
    async search(_sender: string, after: bigint) {
      searches.push(after);
      return { transactions: [], hasNextPage: false, endCursor: null };
    },
  } as SuiReader & { searches: bigint[] };
}

describe("a Sui read whose query carries an after at run time", () => {
  it("the reference states checkpoint 5 and the query after 7: the search reads after checkpoint 5", async () => {
    const r = endpoint();
    const ref = { ...UNSTATED, position: { number: 5n, hash: DIGEST } };
    const a = plain(await exactSui.status(ref, r, { act: "payment", finality: "final", after: 7n } as never));
    expect(r.searches).toEqual([5n]);
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", search: { checkpoint: "9", issued: { number: "5", hash: DIGEST } }, rangeLeft: false, foreign: [] });
  });

  it("the reference states no position and the query after 5: the digest alone is read, with no search", async () => {
    const r = endpoint();
    const a = plain(await exactSui.status(UNSTATED, r, { act: "payment", finality: "final", after: 5n } as never));
    expect(r.searches).toEqual([]);
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });
});
