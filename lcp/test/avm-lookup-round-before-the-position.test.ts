// x402/exact/algorand, the reference stating a position: the Indexer's lookup finds the presented id in a round at or
// before the position. An act decides wherever it lies (read-status rule 16), so a find that is the act asked about
// settles, as a find after the position does, and no block is read. A find that is not the act decides nothing:
// `before-position` is held to the proof of every other `failed`, so it is answered only once the walk of algod's
// blocks, which reads the id's validity at or below the position, is read whole to the head and finds no act; the
// answer states that head as `through`. The read answered `before-position` from the lookup and the block of its round
// alone, with no walk. The payment is OBNAVMFO…, which landed in round 70043020, over the recorded blocks, algod's head
// 70043023 (the profile x402-exact-algorand-note.md, rules 14 and 15).
import { expect, it } from "vitest";
import { toLcpString } from "../src/core.js";
import { avmStatus, type AvmIndexed, type AvmRef } from "../src/avm.js";
import { PAYMENT, positionAt, show, testnetReader } from "./avm-blocks.js";

/** The payment's reference stating position 70043021, the round after the one it landed in. */
const AT: AvmRef = { ...PAYMENT, position: positionAt(70043021n) };

/** The Indexer's lookup of OBNAVMFO…, as the block holds it, carrying the payment's H, at the round `round`. */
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

it("a lookup finding the act in round 70043020, at or before position 70043021: settled, presented yes, no block read", async () => {
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found: lookup(70043020n) } });
  expect(show(await avmStatus(AT, r, { act: "payment", finality: "final" }))).toEqual({ state: "settled", ...named, presented: "yes", foreign: [] });
  expect(r.asked).toEqual([]);
});

it("the reference's H one byte off, the lookup finding the id in round 70043020, at or before position 70043021: the walk, read whole to the head, answers failed, before-position, through the head", async () => {
  const ref: AvmRef = { ...AT, h: "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"] };
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found: lookup(70043020n) } });
  expect(show(await avmStatus(ref, r, { act: "payment", finality: "final" }))).toEqual({
    state: "failed",
    reason: "before-position",
    ...named,
    through: "70043023",
    foreign: [],
  });
  // The walk, from the first valid round through the position, then to the head; the block of the lookup's round is
  // read once, as the walk reads it.
  expect(r.asked).toEqual([70043016n, 70043017n, 70043018n, 70043019n, 70043020n, 70043021n, 70043022n, 70043023n]);
});
