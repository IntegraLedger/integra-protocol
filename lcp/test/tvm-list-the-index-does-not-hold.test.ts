// The TON expiry read lists the payer's W5 wallet from the last transaction its state names, each page asked by a
// transaction the index itself named. An empty page for it shows the index does not hold what the read asked: it ends
// the search there (read-status rule 19), and at the call that begins there the answer is unreadable, history-gap,
// never pending for ever.
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmReader } from "../src/tvm.js";
import { ledgerReader, TVM_REF } from "./tvm-ledger.js";

const VU = TVM_REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;

describe("a TON list page the index answers empty for a transaction it named", () => {
  it("ends the search, history-gap, at the call that begins there", async () => {
    const ledger = ledgerReader({
      head: VU + 100,
      indexed: { first: 1n, last: 50n, utime: VU + 100 },
      wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno },
      txs: [{ hash: "r0", form: "incoming", mc: 20n }],
    });
    const asked: string[] = [];
    const empty: TvmReader = { ...ledger, transactions: async (_a, from) => (asked.push(from.hash), []) };
    expect(await exactTvm.status(TVM_REF, empty, Q)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // The read asked the index for the wallet's last transaction, which its state names.
    expect(asked).toEqual(["r0"]);
  });
});
