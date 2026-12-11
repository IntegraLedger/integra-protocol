// The XRPL reads at coverage `none`, x402/upto/xrpl and mpp/session/xrpl/stock, of an old channel: one the payer opened
// to the same seller, at ledger 900, before the sale's agreement settled by ledger 950. Nothing the payer signs carries
// H, so any channel between the two accounts can be named for the sale. The read placed the create against the position
// at issue alone, an earlier ledger, and answered it `settled`. A create is the sale's only where it comes after the
// agreement the seller's offer states (read-status rule 7): it is never `settled`, whatever position the offer states.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/index.js";
import { sessionXrplStock, type MppChallenge, type MppCredential } from "../src/mpp.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import type { PaymentRequirements } from "../src/x402.js";
import type { XrplReader, XrplStatus } from "../src/xrpl.js";
import { challengeFollowing, challengeStating, following, stating } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));
const U = load("x402-upto-xrpl.json");
const S = load("mpp-session-hedera-solana-xrpl.json");
const QUERY = { act: "payment", finality: "validated" } as const;
/** The ledger of the old channel's create, after the position at issue, 800, and before the agreement's, 950. */
const CREATED = 900;

/** The read under an offer stating the position at issue and the ledger its agreement settled by, where given. */
type Read = (issued: number | undefined, agreed: number | undefined, reader: XrplReader) => Promise<XrplStatus>;

const upto: Read = async (issued, agreed, reader) => {
  const o: PaymentRequirements = issued === undefined ? U.fixed.O : stating(U.fixed.O, issued);
  const option = agreed === undefined ? o : following(o, agreed);
  const ref = await uptoXrpl.reference({ ...U.fixed.P, accepted: option } as never, option);
  if (isRefusal(ref)) throw new Error(ref.code);
  return uptoXrpl.status(ref, reader, QUERY);
};
const stock: Read = async (issued, agreed, reader) => {
  const voucher = S.XS6.presented as MppCredential<MppChallenge>;
  const c = issued === undefined ? voucher.challenge : challengeStating(voucher.challenge, issued);
  const challenge = agreed === undefined ? c : challengeFollowing(c, agreed);
  const ref = await sessionXrplStock.reference({ ...voucher, challenge } as never, challenge);
  if (isRefusal(ref)) throw new Error(ref.code);
  return sessionXrplStock.status(ref, reader, QUERY);
};

describe.each([
  ["x402/upto/xrpl", upto, U.create.blob, U.create.channel],
  ["mpp/session/xrpl/stock", stock, S.XS2.blob, S.XS2.expectChannel],
] as const)("%s: a channel opened before the sale's agreement", (_id, read, blob, channel) => {
  const create = landed(blob as string, { ledgerIndex: CREATED, createdChannels: [channel as string] });
  const tx: XrplReader["tx"] = async (h) => (h === create.hash ? create : { notFound: true, searchedAll: true });
  const entry = { account: U.create.txJson.Account, destination: U.create.txJson.Destination, amount: "10000000", previousTxn: create.hash, previousLedger: CREATED };
  // The channel as the ledger shows it, and as one since closed, its create found in the payer's account_tx.
  const readers: readonly (readonly [string, XrplReader])[] = [
    ["shown", xrplReader({ tx, channel: async () => entry })],
    ["since closed", xrplReader({ tx, accountTx: async (_a, range) => ({ transactions: [create], min: range.min, max: range.max }) })],
  ];
  // The position at issue, ledger 800, before the create; and none.
  for (const issued of [800, undefined]) {
    for (const [state, reader] of readers) {
      it(`the channel ${state}, the position at issue ${issued ?? "not stated"}: never settled`, async () => {
        expect(await read(issued, undefined, reader)).toMatchObject({ state: "pending", reason: "agreement-unshown", transaction: create.hash, position: CREATED, rangeLeft: false });
        expect(await read(issued, 950, reader)).toMatchObject({ state: "failed", reason: "before-position", through: 1000 });
        // The twin: the same channel, for a sale whose agreement settled before it.
        expect(await read(issued, 850, reader)).toMatchObject({ state: "settled", transaction: create.hash });
      });
    }
  }
});
