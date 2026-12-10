// A transfer of zero emits no event, so the read places the dispatch events of the utility, proxy and multisig pallets
// on the signed call to see whether it ran. It counted its readings across the whole call and, past 4,096 of them, took
// none of the calls of zero to have run. A utility.batch_all of 60 calls whose events list an ItemCompleted for each, as
// the pallet emits it, reached that count: the payer's transfer of zero to the payee, which ran, was lost, and the act
// read as one naming no account (the profile, rule 8).
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

describe("the readings of a dispatch that places the events of a long batch", () => {
  it("a utility.batch_all of 60 calls, an ItemCompleted for each: the transfer of zero to the payee ran, settled, naming it", async () => {
    const calls = [call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent(), ...Array.from({ length: 58 }, () => call.remark())];
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ...Array.from({ length: 59 }, () => ev.itemCompleted()), ev.batchCompleted(), ev.success()];
    const raw = signed(PAYER, NONCE, call.batchAll(calls));
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) } };
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(presented), readerOf(ledger, asked), { act: "payment", finality: "finalized", after: 99n });
    expect(asked).toContain("extrinsic 100 0");
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "0", to: hex(PAYEE), transaction, place: "call 0" }],
      signer: hex(PAYER),
      presented: "no",
      foreign: [],
    });
  });
});
