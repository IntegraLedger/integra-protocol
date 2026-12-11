// x402/exact/algorand: a search position given to a reference that states a position is held to the positions the walk
// writes for that reference and that position (the profile x402-exact-algorand-note.md, rule 15). The walk reads the
// id's validity at or below the position, then every round after it; where `lastValid` is below the position, it skips
// the rounds above `lastValid` and at or below the position, and writes no position there. Before, a walk position at
// the position given was taken there, so `{ walked: after }` claimed the id's validity read, and a walk position
// written for another position was taken as one written for this one. The payment is OBNAVMFO…, which landed in round
// 70043020 and is valid through round 70043316, over the recorded blocks.
import { expect, it } from "vitest";
import { avmStatus, type AvmRef, type AvmWalk } from "../src/avm.js";
import { HASH_AFTER_WINDOW, PAYMENT, positionAt, show, testnetReader } from "./avm-blocks.js";

const unparseable = { state: "unreadable", reason: "unparseable", foreign: [] };

it("a walk position at the position stated, which is above lastValid: unparseable, never a lapse of a payment that landed", async () => {
  // From position 70043317, one past lastValid, the walk reads rounds 70043016 to 70043316 and then 70043318 on: it
  // writes no position at 70043317. Taken there, the walk read whole to a head of 70043317 answered the id lapsed.
  const r = testnetReader({ head: 70043317n });
  const search: AvmWalk = { walked: 70043317n, after: 70043317n, hash: HASH_AFTER_WINDOW };
  const ref: AvmRef = { ...PAYMENT, position: { number: 70043317n, hash: HASH_AFTER_WINDOW } };
  expect(show(await avmStatus(ref, r, { act: "payment", finality: "final", search }))).toEqual(unparseable);
  expect(r.asked).toEqual([]);
});

it("a walk position made under another stated position: unparseable, never the id unconsumed", async () => {
  // Written from position 70043030, given to a reference stating position 70043019. Taken, it claimed rounds 70043016
  // to 70043025 read, the block of round 70043020 among them, which this read never read, and answered the id
  // unconsumed.
  const r = testnetReader({ head: 70043025n });
  const search: AvmWalk = { walked: 70043025n, after: 70043030n, hash: positionAt(70043030n).hash };
  const ref: AvmRef = { ...PAYMENT, position: positionAt(70043019n) };
  expect(show(await avmStatus(ref, r, { act: "payment", finality: "final", search }))).toEqual(unparseable);
  expect(r.asked).toEqual([]);
});
