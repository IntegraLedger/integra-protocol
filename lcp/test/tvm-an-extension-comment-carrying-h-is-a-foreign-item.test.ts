// W5 runs the actions an installed extension sends it, op `extn`, from the extension's own account, with no signature of
// the wallet's key (wallet_v5.fc, `recv_internal`). The TON expiry read followed such an action only where its Jetton
// `transfer` carried H; one that sent a plain comment carrying H was never classified, so no answer named it. It is an
// act of another kind than the act asked about, under another account's signature: a foreign item, named with the first
// reason that holds, `payee-signed` where the extension's account is the option's payee and `other-signer` otherwise
// (read-status rule 14).
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmReader } from "../src/tvm.js";
import { ledgerReader, STRANGER, TVM_REF, type LedgerTx } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;

describe("an extension's plain comment carrying H", () => {
  it("is a foreign item signed by the extension's account: other-signer, and payee-signed where it is the payee", async () => {
    const txs: LedgerTx[] = [
      { hash: "x2", form: "extension", source: STRANGER, sends: "comment", mc: 12n, lt: "5002" },
      { hash: "x1", form: "extension", source: REF.payee, sends: "comment", mc: 11n, lt: "5001" },
      { hash: "w5", form: "request", mc: 10n, lt: "5000" },
    ];
    const inner = ledgerReader({ head: VU - 100, indexed: { first: 1n, last: 50n, utime: VU - 100 }, wallet: { status: "active", code: "w5", seqno: REF.seqno + 1 }, txs });
    const listed: string[] = [];
    const reader: TvmReader = {
      ...inner,
      transactions: async (account, from, limit) => {
        const page = await inner.transactions(account, from, limit);
        listed.push(...page.map((t) => t.hash));
        return page;
      },
    };
    const got = await exactTvm.status(REF, reader, Q);
    // The list gave both extensions' transactions.
    expect(listed).toEqual(["x2", "x1", "w5"]);
    expect(got).toMatchObject({ state: "settled", transaction: "w5", presented: "yes" });
    expect(got.foreign.map((f) => [f.transaction, f.reason, f.signer, f.position])).toEqual([
      ["x1", "payee-signed", REF.payee, 11n],
      ["x2", "other-signer", STRANGER, 12n],
    ]);
  });
});
