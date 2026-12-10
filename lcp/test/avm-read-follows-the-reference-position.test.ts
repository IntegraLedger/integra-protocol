// x402/exact/algorand: the read starts from the position at issue the reference states, which `reference` takes from
// the option the payment answers, as the seller issued it, and from nowhere else (read-status rule 4). Before, the read
// started from the `after` its caller wrote into the query, so a caller could move the start the seller stated, or give
// one where the seller stated none. A caller that still writes `after` into its query at run time now changes nothing.
// The payment is OBNAVMFO…, which landed in round 70043020, over the recorded blocks, algod's head 70043023; the
// reference's H is one byte off, so the landed transaction consumed the id and is not the act, and the answer turns on
// where the read starts. Each position's hash is the one the next round's recorded block names as `prev`.
import { expect, it } from "vitest";
import { toLcpString } from "../src/core.js";
import { avmStatus, type AvmIndexed, type AvmRef } from "../src/avm.js";
import { PAYMENT, show, testnetReader } from "./avm-blocks.js";

/** The Indexer's lookup of OBNAVMFO…, as the block holds it, in round 70043020. */
const found: AvmIndexed = {
  id: PAYMENT.txid,
  confirmedRound: 70043020n,
  type: "axfer",
  sender: PAYMENT.sender,
  authAddr: null,
  signature: "sig",
  note: new TextEncoder().encode(toLcpString(PAYMENT.h)),
  transfer: { assetId: 10458941n, receiver: PAYMENT.payee, amount: 900n, closeTo: null, closeAmount: 0n, assetSender: null },
  inner: [],
};
const OTHER: AvmRef = { ...PAYMENT, h: "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"] };
const named = {
  transaction: PAYMENT.txid,
  position: "70043020",
  finality: "final",
  moved: [{ asset: "10458941", amount: "900", to: PAYMENT.payee, transaction: PAYMENT.txid, place: "arcv" }],
  signer: PAYMENT.sender,
  authority: "sig",
};

it("a reference stating round 70043021, a query carrying after 70043019: the walk starts from the reference's round, failed, before-position", async () => {
  const ref: AvmRef = { ...OTHER, position: { number: 70043021n, hash: "BENJ6JHIX2SCLBKP7MEFL5OE67UJXHVXP2D6TI4NXEOS3DOKQPEA" } };
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found } });
  const query = { act: "payment", finality: "final", after: 70043019n } as const;
  expect(show(await avmStatus(ref, r, query as never))).toEqual({ state: "failed", reason: "before-position", ...named, through: "70043023", foreign: [] });
});

it("a reference stating round 70043019, a query carrying after 70043021: the walk starts from the reference's round, failed, instrument-consumed", async () => {
  const ref: AvmRef = { ...OTHER, position: { number: 70043019n, hash: "2K54KXZ7IW4GGUSNOJSATJPCY4H6MGMGMAAGORFDGPFCF33FZ7PQ" } };
  const r = testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found } });
  const query = { act: "payment", finality: "final", after: 70043021n } as const;
  expect(show(await avmStatus(ref, r, query as never))).toEqual({ state: "failed", reason: "instrument-consumed", ...named, through: "70043023", foreign: [] });
});

it("a reference stating no position, a query carrying after 70043019: the read has no position at issue, walks no block, and proves no absence", async () => {
  const r = {
    ...testnetReader({ head: 70043023n, lookup: { currentRound: 70043023n, found } }),
    accountPage: async () => ({ currentRound: 70043023n, transactions: [] }),
  };
  const query = { act: "payment", finality: "final", after: 70043019n } as const;
  const a = show(await avmStatus(OTHER, r, query as never)) as { state: string; reason: string };
  expect([a.state, a.reason]).toEqual(["pending", "absence-unproven"]);
  expect(r.asked).toEqual([]);
});
