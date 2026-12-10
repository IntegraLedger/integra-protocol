// The payer's own extrinsic at the signed nonce, holding the remark of H and paying the payee, over
// `POLKADOT_BOUNDS.extrinsic` bytes: the read held its search there, `too-large`, at every call, since it decodes no
// call over the bound, and a payment that landed and is final was never answered. Its call is needed only for the
// transfers of zero, which emit no event; here the events show the transfer to the payee, and the read answers it.
import { describe, expect, it } from "vitest";
import { POLKADOT_BOUNDS, polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

describe("the payer's act over the extrinsic bound", () => {
  it("is read by its preamble, its Remarked event and its transfers: settled, presented no", async () => {
    const padding = new Uint8Array(POLKADOT_BOUNDS.extrinsic + 100);
    const raw = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 10_000), call.remarkWithEvent(), call.remark(padding)]));
    expect(raw.length).toBeGreaterThan(POLKADOT_BOUNDS.extrinsic);
    const events = [ev.transferred(PAYER, PAYEE, 10_000), ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) } };
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(presented), readerOf(ledger, asked), { act: "payment", finality: "finalized", after: 99n });
    expect(asked).toContain("raw 100");
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "10000", to: hex(PAYEE), transaction, place: 0 }],
      signer: hex(PAYER),
      presented: "no",
      foreign: [],
    });
  });
});
