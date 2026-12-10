// The TON read follows the request's Jetton transfer by its lookups by message hash (TON Center v3's
// `transactionsByMessage?msg_hash=…`): the `transfer` to the payer's Jetton wallet, then the `internal_transfer` that
// wallet sends to the recipient's. A message's hash commits to its destination and body, and the answer names the
// message each transaction took (`in_msg.hash`, `TonTx.inMsgHash`). Before lcp 0.9.0's fix the read took the first
// transaction such a lookup answered, held to nothing: here the request's transfer was delivered elsewhere, and the
// endpoint answers the internal transfer's lookup with another delivery, to the payee's Jetton wallet, as a stale backend
// or a proxy matching an answer to another request can. The read answered settled, `presented: yes`. Recover took
// another transaction's body under the hash asked likewise. Constructed ledger (tvm-ledger.ts).
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmReader, type TvmRef } from "../src/tvm.js";
import { ledgerReader, TVM_V, type LedgerSpec } from "./tvm-ledger.js";

const REF: TvmRef = TVM_V.V4.ref;
const O = TVM_V.fixed.O;
const Q = { act: "payment", finality: "finalized" } as const;
const SPEC: Omit<LedgerSpec, "txs"> = {
  head: REF.validUntil - 100,
  indexed: { first: 1n, last: 50n, utime: REF.validUntil - 100 },
  wallet: { status: "active", code: "w5", seqno: REF.seqno + 1 },
};

describe("x402/exact/tvm: a lookup by message hash answered with a transaction that took another message", () => {
  it("is out of the reader's form, unparseable, never settled on the delivery it names", async () => {
    const away = ledgerReader({ ...SPEC, txs: [{ hash: "w5", form: "request", delivery: "elsewhere" }] });
    const paid = ledgerReader({ ...SPEC, txs: [{ hash: "w5", form: "request" }] });
    // Read honestly, the transfer went to another account: no act, pending.
    expect(await exactTvm.status(REF, away, Q)).toMatchObject({ state: "pending" });
    // The payee's delivery, which took the internal transfer to the payee's Jetton wallet, another message.
    const toPayee = (await paid.byInMessage("w5:t0"))[0]!.outMsgs[0]!.hash;
    const swapped: TvmReader = {
      ...away,
      byInMessage: async (h) => (h.includes(":i") ? paid.byInMessage(toPayee) : away.byInMessage(h)),
    };
    expect(await exactTvm.status(REF, swapped, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    // The same answer, with the message it took left out, holds to nothing either.
    const unnamed: TvmReader = {
      ...away,
      byInMessage: async (h) => (await away.byInMessage(h)).map(({ inMsgHash: _, ...t }) => t),
    };
    expect(await exactTvm.status(REF, unnamed, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("recover refuses a transaction whose hash is not the one asked, tvm/unreadable, and takes the one asked in either spelling", async () => {
    const row = TVM_V.V4.recover[0] as { inBodyHex: string; expect: string };
    const hex = `${"5a".repeat(32)}`;
    const base64 = Buffer.from(hex, "hex").toString("base64");
    const reader = (named: string): TvmReader =>
      ({
        network: REF.network,
        byHash: async () => ({ hash: named, account: TVM_V.fixed.jettonWallet, aborted: false, finality: 2, outMsgs: [], inBody: Uint8Array.from(Buffer.from(row.inBodyHex, "hex")) }),
      }) as unknown as TvmReader;
    expect(await exactTvm.recover({ network: REF.network, tx: hex, option: O }, reader(base64))).toBe(row.expect);
    expect(await exactTvm.recover({ network: REF.network, tx: hex, option: O }, reader(`${"5b".repeat(32)}`))).toEqual({ refused: true, code: "tvm/unreadable" });
  });
});
