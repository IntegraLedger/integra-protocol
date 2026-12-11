// read-status rule 4 and x402-exact-near-memo.md, rule 8: the search for H of a NEAR payment starts from the position
// at issue its reference states, which `reference` takes from the option the payment answers, as the seller issued it.
// `status` took its start from the query's `after`, which its caller chose apart from the offer: a caller could start
// the search past the act, or start one the offer never stated. The query takes no position now, and an `after` a caller
// still writes into it at run time is not read: the read follows the reference.
//
// The ledger is x402-exact-near.json's first read row's: the presented delegate, run by the relayer's transaction at
// height 200000010, FINAL. Each case asserts the height from which the read asked the changes of the payer's keys.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactNear, type NearReader, type NearRef } from "../src/near.js";
import { ledgerReader, REF } from "./read-kit/forms/near.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-near.json", import.meta.url), "utf8"));
/** A block hash in base58 (constructed; the read does not hold the ledger to it). */
const HASH = "BgmWRA2652tifoNhGNKC2NstWDWtmviDkkHLoQrXyEM7";

/** The first read row's ledger; `from` records the height each read of the payer's key changes was asked from. */
function reader(): NearReader & { from: bigint[] } {
  const base = ledgerReader(V.read.rows[0].ledger, REF.payer, REF.publicKey);
  const from: bigint[] = [];
  return { ...base, from, accountKeyChanges: async (account, f, to) => (from.push(f), base.accountKeyChanges(account, f, to)) };
}

describe("a NEAR read whose query carries an after at run time", () => {
  it("the reference states height 200000000 and the query after 200000020: the search reads from height 200000001", async () => {
    const r = reader();
    const ref: NearRef = { ...REF, position: { number: 200000000n, hash: HASH } };
    const a = await exactNear.status(ref, r, { act: "payment", finality: "final", after: 200000020n } as never);
    expect(r.from).toEqual([200000001n]);
    expect(a.state).toBe("settled");
  });

  it("the reference states no position and the query after 200000000: the search reads from the chain's first block", async () => {
    const r = reader();
    const a = await exactNear.status(REF, r, { act: "payment", finality: "final", after: 200000000n } as never);
    expect(r.from).toEqual([0n]);
    expect(a.state).toBe("settled");
  });
});
