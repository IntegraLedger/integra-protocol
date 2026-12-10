// x402/exact/algorand, the reference stating a position: the Indexer's lookup finds the presented id, but its answer,
// or the reader's mapping of it, leaves out a member the act test reads, here the note or the signature. The walk reads
// the same entry in the recorded block of round 70043020, under the block's transaction commitment, and that entry is
// the act asked about: the payer's key-signed transfer to the payee whose note is H. Before, the lookup's reading of
// the id stood in place of the walk's, and once the walk was read whole the read answered `failed`,
// `instrument-consumed`, naming a payment that landed; the walk's reading decides now (the profile
// x402-exact-algorand-note.md, rules 14 and 15).
import { expect, it } from "vitest";
import { toLcpString } from "../src/core.js";
import { avmStatus, type AvmIndexed, type AvmRef, type AvmWalk } from "../src/avm.js";
import { PAYMENT, positionAt, show, testnetReader } from "./avm-blocks.js";

const AT: AvmRef = { ...PAYMENT, position: positionAt(70043019n) };

/** The Indexer's lookup of OBNAVMFO…, every member as the block holds it, but the note left out. */
const noNote: AvmIndexed = {
  id: PAYMENT.txid,
  confirmedRound: 70043020n,
  type: "axfer",
  sender: PAYMENT.sender,
  authAddr: null,
  signature: "sig",
  note: new Uint8Array(0),
  transfer: { assetId: 10458941n, receiver: PAYMENT.payee, amount: 900n, closeTo: null, closeAmount: 0n, assetSender: null },
  inner: [],
};

/**
 * The read from position 70043019, which the reference states, algod's head 70043023, each call from the position the
 * call before answered.
 */
async function readUntilDecided(found: AvmIndexed | null) {
  let search: AvmWalk | undefined;
  for (let call = 1; call < 20; call++) {
    const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found } });
    const a = await avmStatus(AT, r, { act: "payment", finality: "final", ...(search === undefined ? {} : { search }) });
    if (a.state !== "pending" || a.reason !== "search-incomplete") return show(a);
    search = a.search as AvmWalk;
  }
  throw new Error("no answer but search-incomplete");
}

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

it("the control: the lookup finding nothing, the walk reads the entry: settled, presented yes", async () => {
  expect(await readUntilDecided(null)).toEqual(SETTLED);
});

it("the lookup answering the id with its note left out: settled, presented yes, as the walk reads the entry", async () => {
  expect(await readUntilDecided(noNote)).toEqual(SETTLED);
});

it("the lookup answering the id with its signature left out: settled, presented yes, as the walk reads the entry", async () => {
  const noSignature = { ...noNote, note: new TextEncoder().encode(toLcpString(PAYMENT.h)), signature: "none" as const };
  expect(await readUntilDecided(noSignature)).toEqual(SETTLED);
});
