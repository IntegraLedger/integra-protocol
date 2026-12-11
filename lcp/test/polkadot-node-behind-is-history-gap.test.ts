// An endpoint that shows it does not hold what the read asked ends the search, `history-gap` (read-status rule 19): at
// the position the call began from the read is unreadable by that reason, as a fault no call passes surfaces. The read
// answered three such reads with a `pending` that gave no reason, held at the block the call began from: a block above
// the finalized height that the endpoint answers it does not hold, a position given past the head the endpoint serves,
// and the record of an item of a block whose raw extrinsics it served.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const UNCONSUMED = { finalized: BigInt(NONCE), head: BigInt(NONCE) };
const GAP = { state: "unreadable", reason: "history-gap", foreign: [] };

describe("an endpoint behind what the read asks, at the position the call began from", () => {
  it("a block above the finalized height that the endpoint does not hold, the first the call reads: unreadable, history-gap", async () => {
    const ledger: Ledger = { blocks: new Map(), finalized: 100n, head: 105n, nonce: UNCONSUMED, missing: [101n] };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 100n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(asked).toContain("raw 101");
    expect(plain(answer)).toEqual(GAP);
  });

  it("a search position past the head the endpoint serves: unreadable, history-gap", async () => {
    const ledger: Ledger = { blocks: new Map(), finalized: 100n, head: 100n, nonce: UNCONSUMED };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 90n), readerOf(ledger, asked), {
      act: "payment",
      finality: "finalized",
      search: { next: 120n },
    });
    // The endpoint's heights were read, and the hash of the block at the position at issue, and no block and no runtime:
    // the search position names blocks it does not serve, and no answer needs the reference held to the presented
    // extrinsic.
    expect(asked).toEqual(["hash 90"]);
    expect(plain(answer)).toEqual(GAP);
  });

  it("the record of an item holding the remark, in a block whose raw extrinsics the endpoint served, which it answers it does not hold: unreadable, history-gap", async () => {
    const raw = signed(new Uint8Array(32).fill(0x22), 0, call.remarkWithEvent());
    const ledger: Ledger = {
      blocks: new Map([[101n, [{ raw, events: [ev.remarked(new Uint8Array(32).fill(0x22)), ev.success()], noRecord: true }]]]),
      finalized: 100n,
      head: 101n,
      nonce: UNCONSUMED,
    };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 100n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(asked).toContain("extrinsic 101 0");
    expect(plain(answer)).toEqual(GAP);
  });
});
