// A transfer to a `MultiAddress::Index` destination on Polkadot Asset Hub (the profile, rule 8). The runtime's address is
// `MultiAddress<AccountId, ()>`, so `Index` carries `()`, which SCALE encodes as no byte, and its lookup is
// `AccountIdLookup<AccountId, ()>`, which resolves `Id` alone: the call fails at dispatch, `CannotLookup`, and names no
// account; the indices pallet (43) holds no index the address could name (polkadot-fellows/runtimes v2.7.1,
// asset-hub-polkadot `lib.rs`; polkadot-sdk at 23b84ba4, `sp_runtime::traits::AccountIdLookup`). The read decoded no
// destination but `Id`, so a call holding one did not decode, and the read took a later suffix, the remark, as the whole
// call: the payer's transfer of zero to the payee beside it in a `utility.force_batch` was lost, and the act read as
// naming no account. Decoded, the item that fails is read as failing, and the transfer of zero after it as run.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, compact, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));

/** `assets.transfer_keep_alive(ASSET, MultiAddress::Index(()), 0)`: the variant byte 0x01 and no index. */
const TO_INDEX = [50, 9, ...compact(ASSET), 0x01, ...compact(0)];

describe("the payer's utility.force_batch whose first call transfers to a MultiAddress::Index", () => {
  it("reads that call as failing and the transfer of zero to the payee after it as run: settled, naming it", async () => {
    const raw = signed(PAYER, NONCE, call.forceBatch([TO_INDEX, call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]));
    const events = [
      ev.itemFailed(),
      ev.itemCompleted(),
      ev.remarked(PAYER),
      ev.itemCompleted(),
      { pallet: "utility", method: "BatchCompletedWithErrors", data: [] },
      ev.success(),
    ];
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw, events }]]]),
      finalized: 100n,
      head: 100n,
      nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
    };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED), readerOf(ledger, asked), { act: "payment", finality: "finalized", after: 99n });
    // The search read the record of the payer's extrinsic at the signed nonce.
    expect(asked).toContain("extrinsic 100 0");
    // The act asked about (read-status rules 7 to 9): the payer's, carrying H, its transfer of zero to the payee run,
    // named by its place, the force_batch's second call; not the payment presented.
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "0", to: hex(PAYEE), transaction, place: "call 1" }],
      signer: hex(PAYER),
      presented: "no",
      foreign: [],
    });
    // The call was decoded under the extensions of its block's runtime, read for it.
    expect(asked).toContain("runtime 100");
  });
});
