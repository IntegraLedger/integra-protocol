// The read decodes a signed call to find the transfers of zero that ran as the payer, which emit no event. Its decode
// gave up on a batch of more than 64 calls, a call nested more than four deep, and a multisig wrapper naming more than
// 100 other signatories; the scan for the call's start then took a later call, one the extrinsic's call ends with, as
// the whole call, and the transfer of zero to the payee was lost. None of these is a bound the runtime imposes on what
// it decodes: an extrinsic so built lands, and the batch reports a dispatch that fails. Each extrinsic here is the
// payer's own at the signed nonce, holding the remark of H, whose only transfer to the payee is one of zero: the act
// on a payment (the profile, rule 8).
import { describe, expect, it } from "vitest";
import { POLKADOT_BOUNDS, polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));

/** The read of the payer's extrinsic at the signed nonce, the one item of block 100, final. */
async function readOf(callBytes: number[], events: ReturnType<typeof ev.success>[]) {
  const raw = signed(PAYER, NONCE, callBytes);
  expect(raw.length).toBeLessThanOrEqual(POLKADOT_BOUNDS.extrinsic);
  const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) } };
  const asked: Asked = [];
  const answer = await polkadotStatus(refOf(PRESENTED), readerOf(ledger, asked), { act: "payment", finality: "finalized", after: 99n });
  // The search read the record of the payer's extrinsic, the one that consumed the nonce.
  expect(asked).toContain("extrinsic 100 0");
  return plain(answer);
}

/** The settled answer naming the transfer of zero to the payee at `place`. */
const settledWith = (place: string) => {
  const transaction = `${blockHash(100n)}-0`;
  return {
    state: "settled",
    transaction,
    position: "100",
    finality: "finalized",
    moved: [{ asset: `assets:${ASSET}`, amount: "0", to: hex(PAYEE), transaction, place }],
    signer: hex(PAYER),
    presented: "no",
    foreign: [],
  };
};

describe("the payer's transfer of zero, in a call the former caps did not decode", () => {
  it("a utility.batch_all of 65 calls, the first a transfer of zero to the payee: settled, naming it", async () => {
    const calls = [call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent(), ...Array.from({ length: 63 }, () => call.remark())];
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ...Array.from({ length: 64 }, () => ev.itemCompleted()), ev.batchCompleted(), ev.success()];
    expect(await readOf(call.batchAll(calls), events)).toEqual(settledWith("call 0"));
  });

  it("a transfer of zero to the payee under five nested utility.batch_all: settled, naming it", async () => {
    let c = call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]);
    for (let i = 0; i < 4; i++) c = call.batchAll([c]);
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted()];
    for (let i = 0; i < 4; i++) events.push(ev.itemCompleted(), ev.batchCompleted());
    events.push(ev.success());
    expect(await readOf(c, events)).toEqual(settledWith("call 0 0 0 0 0"));
  });

  it("a utility.batch whose third call is a multisig.as_multi_threshold_1 naming 101 other signatories, which the runtime refuses at dispatch: settled, naming the transfer of zero before it", async () => {
    const others = Array.from({ length: 101 }, (_, i) => new Uint8Array(32).fill(i + 1));
    const calls = [call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent(), call.asMultiThreshold1(others, call.remark())];
    // pallet_multisig refuses more than MaxSignatories − 1 others (TooManySignatories); the batch stops there.
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchInterrupted(2), ev.success()];
    expect(await readOf(call.batch(calls), events)).toEqual(settledWith("call 0"));
  });
});
