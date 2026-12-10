// x402/exact/algorand, the reference stating a position: the Indexer's lookup is made first, and only finds sooner what
// the walk of algod's blocks reads. Before, a lookup the reader rejected, or answered out of its form, ended every read
// `unreadable`, though the walk alone decides: an Indexer that refused the lookup stopped every read, and a reader with
// algod alone could read nothing. The lookup is now unread there, and the walk decides; with no position it still ends
// the read, since the listing it leads is no proof (the profile x402-exact-algorand-note.md, rules 11 and 15). The
// payment is OBNAVMFO…, which landed in round 70043020, read over the recorded blocks from position 70043019, which its
// reference states.
import { expect, it } from "vitest";
import { avmStatus, type AvmReader, type AvmRef } from "../src/avm.js";
import { PAYMENT, positionAt, show, testnetReader } from "./avm-blocks.js";

const AT: AvmRef = { ...PAYMENT, position: positionAt(70043019n) };

const SETTLED = {
  state: "settled",
  transaction: PAYMENT.txid,
  position: "70043020",
  finality: "final",
  moved: [{ asset: "10458941", amount: "900", to: PAYMENT.payee, transaction: PAYMENT.txid, place: "arcv" }],
  signer: PAYMENT.sender,
  authority: "sig",
  presented: "yes",
  foreign: [],
};

/** The recorded blocks, algod's head 70043023, with the Indexer's lookup answering as `transaction` does. */
const reader = (transaction: AvmReader["transaction"]): AvmReader => ({ ...testnetReader({ head: 70043023n }), transaction });

it("a lookup the reader rejects, the reference stating a position: the walk decides, settled, presented yes", async () => {
  const r = reader(async () => {
    throw new Error("the Indexer refused the lookup");
  });
  expect(show(await avmStatus(AT, r, { act: "payment", finality: "final" }))).toEqual(SETTLED);
});

it("a lookup answered out of the reader's form, the reference stating a position: the walk decides, settled, presented yes", async () => {
  const r = reader(async () => ({}) as never);
  expect(show(await avmStatus(AT, r, { act: "payment", finality: "final" }))).toEqual(SETTLED);
});

it("a lookup the reader rejects, the reference stating no position: unreadable by its reason, as before", async () => {
  const r = reader(async () => {
    throw new Error("the Indexer refused the lookup");
  });
  expect(await avmStatus(PAYMENT, r, { act: "payment", finality: "final" })).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
});
