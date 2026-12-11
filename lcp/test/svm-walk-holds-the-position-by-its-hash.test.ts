// The walk holds the position at issue to the chain by its hash (read-status rules 4 and 19): the first block above the
// position names its parent's slot and blockhash, which must be the position's own. Over Solana devnet's recorded
// blocks (fixtures/svm-walk-devnet.json), with the payment and H′ of svm-devnet-payment.ts. Each position at issue below
// that is not a block of the chain is a recorded blockhash beside a slot it is not that slot's: the read took any hash,
// and proved absence from a position no block of the chain bears out, `failed`.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { recordedAt } from "./svm-devnet-blocks.js";
import { untilWalked } from "./svm-chain.js";
import { BASE, LANDING, PAYMENT, POSITION, WINDOW_END, hPrime, nodeAt, positionIn, refOf, wire } from "./svm-devnet-payment.js";

const query = { act: "payment" as const, finality: "finalized" as const };
const walked = (ref: SvmRef, reader: SvmReader) =>
  untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }));
const MISMATCH = { state: "unreadable", reason: "position-mismatch", foreign: [] };
/** The slot of the position, under the blockhash of the block above it. */
const OTHER_HASH = { number: POSITION, hash: recordedAt(BASE).hash };

describe("the walk holds the position at issue to the chain by its hash", () => {
  it("the control: the position as the chain holds it, the message never landed: failed, instrument-unused", async () => {
    const answers = await walked(await refOf(hPrime), nodeAt({ confirmed: WINDOW_END, finalized: WINDOW_END }));
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });

  it("the block at the position's slot has another blockhash, and the message never landed: position-mismatch, never failed, at every call from the position the last pending answer gave", async () => {
    const ref = await refOf(hPrime, OTHER_HASH);
    const reader = nodeAt({ confirmed: WINDOW_END, finalized: WINDOW_END });
    const answers = await walked(ref, reader);
    expect(answers.at(-1)).toEqual(MISMATCH);
    expect(answers.slice(0, -1).every((a) => a.state === "pending")).toBe(true);
    expect(await svmStatus(ref, reader, { ...query, search: positionIn(answers.at(-2)) })).toEqual(MISMATCH);
  });

  it("the block at the position's slot has another blockhash, and the walk finds the payment the listing left out: settled", async () => {
    const reader = nodeAt({ confirmed: WINDOW_END, finalized: WINDOW_END }, [], undefined, [PAYMENT.transaction]);
    const answers = await walked(await refOf(wire, OTHER_HASH), reader);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: LANDING });
  });

  it("a position at a skipped slot, 531,155,990, which block 531,155,992 shows to hold no block, naming 531,155,987 as its parent: position-mismatch", async () => {
    const skipped = { number: 531_155_990n, hash: recordedAt(531_155_987n).hash };
    const asked: bigint[] = [];
    const answers = await walked(await refOf(hPrime, skipped), nodeAt({ confirmed: 531_155_992n, finalized: 531_155_992n }, asked));
    expect(answers.at(-1)).toEqual(MISMATCH);
    // The walk ends at that block: it reads none below it, where the message's window lies.
    expect(asked).toEqual([531_155_992n]);
  });
});
