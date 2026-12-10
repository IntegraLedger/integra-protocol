// x402/exact/algorand, with a position given: the Indexer's lookup finds the presented id in a round at or before the
// position. That round is an index's reading. Before, it alone answered `failed`, `before-position`. Now the read holds
// it to the block of that round: the block, held to its header, must commit the presented entry. Where it does, the
// answer is `before-position`, naming the entry as the block holds it; where it does not, the lookup decides nothing and
// the walk decides (the profile x402-exact-algorand-note.md, rules 14 and 15). The payment is OBNAVMFO…, which landed in
// round 70043020, over the recorded blocks, algod's head 70043023.
import { expect, it } from "vitest";
import { toLcpString } from "../src/core.js";
import { avmStatus, type AvmIndexed } from "../src/avm.js";
import { PAYMENT, show, testnetReader } from "./avm-blocks.js";

/** The Indexer's lookup of OBNAVMFO…, as the block holds it, at the round `round`. */
const lookup = (round: bigint): AvmIndexed => ({
  id: PAYMENT.txid,
  confirmedRound: round,
  type: "axfer",
  sender: PAYMENT.sender,
  authAddr: null,
  signature: "sig",
  note: new TextEncoder().encode(toLcpString(PAYMENT.h)),
  transfer: { assetId: 10458941n, receiver: PAYMENT.payee, amount: 900n, closeTo: null, closeAmount: 0n, assetSender: null },
  inner: [],
});
const named = {
  transaction: PAYMENT.txid,
  position: "70043020",
  finality: "final",
  moved: [{ asset: "10458941", amount: "900", to: PAYMENT.payee, transaction: PAYMENT.txid, place: "arcv" }],
  signer: PAYMENT.sender,
  authority: "sig",
};

it("a lookup naming round 70043018, at or before position 70043019, whose block does not hold the entry: the walk settles it, presented yes", async () => {
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found: lookup(70043018n) } });
  expect(show(await avmStatus(PAYMENT, r, { act: "payment", finality: "final", after: 70043019n }))).toEqual({ state: "settled", ...named, presented: "yes", foreign: [] });
  // The block of the round the lookup named, then the walk from the first valid round to the act's block.
  expect(r.asked).toEqual([70043018n, 70043016n, 70043017n, 70043018n, 70043019n, 70043020n]);
});

it("a lookup naming round 70043020, at or before position 70043021, whose block commits the entry: failed, before-position, that block alone read", async () => {
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found: lookup(70043020n) } });
  expect(show(await avmStatus(PAYMENT, r, { act: "payment", finality: "final", after: 70043021n }))).toEqual({ state: "failed", reason: "before-position", ...named, foreign: [] });
  expect(r.asked).toEqual([70043020n]);
});
