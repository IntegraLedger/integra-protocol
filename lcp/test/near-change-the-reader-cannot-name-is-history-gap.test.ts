// A change of one of the payer's access keys whose transaction the reader cannot name. The RPC's `changes` gives each
// change its cause: a transaction (`transaction_processing`) where the key's nonce moved as that transaction was taken
// in, and a receipt (`receipt_processing`) where a receipt changed the key, as a key added to the account is, which a
// reader names only where the node reads the receipt back to its transaction (`EXPERIMENTAL_receipt_to_tx`) or a
// transaction the read read lists it. Such a change held the search at it with no reason: every call that
// began there answered `pending`, `search-incomplete`, at the same position, for ever. Under read-status rule 19 the
// call that moves the search on answers `pending` at that change, and the call that begins at it answers `unreadable`,
// `history-gap`.
import { describe, expect, it } from "vitest";
import { exactNear, type NearCursor, type NearReader, type NearRef } from "../src/near.js";
import { ledgerReader, outcomeOf, REF, REF_AT, type LedgerJson } from "./read-kit/forms/near.js";

const KEY2 = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const KEY3 = "ed25519:GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq";
// The key's nonce below the signed one at a final block past max_block_height: what the search decides. The payer's own
// transaction with its second key at 200000010, named by its cause; at 200000020 a third key added to the account by a
// receipt, its nonce the one nearcore gives a key added there ((height - 1) * 10^6), which the reader cannot name.
const LEDGER: LedgerJson = {
  final: "200000070",
  latest: "200000075",
  key: { final: { nonce: "100", blockHeight: "200000070" }, optimistic: { nonce: "100", blockHeight: "200000075" } },
  changes: [
    { account: REF.payer, height: "200000010", publicKey: KEY2, nonce: "7", transaction: { hash: "N1", signer: REF.payer } },
    { account: REF.payer, height: "200000020", publicKey: KEY3, nonce: "200000019000000" },
  ],
  txs: {
    N1: {
      status: "FINAL",
      transaction: { signerId: REF.payer, publicKey: KEY2, nonce: "7", receiverId: REF.payer, actions: [null] },
      delegate: null,
      receipts: [{ id: "N1-own", executor: REF.payer, outcome: "success", height: "200000010" }],
    },
  },
};

/** The reader over the ledger, each range of key changes and each transaction it is asked for recorded. */
function watched(asked: string[]): NearReader {
  const base = ledgerReader(LEDGER, REF.payer, REF.publicKey);
  return {
    ...base,
    accountKeyChanges: async (account, from, to) => (asked.push(`changes ${from}`), base.accountKeyChanges(account, from, to)),
    txStatus: async (hash, signer) => (asked.push(`tx ${hash}`), base.txStatus(hash, signer)),
  };
}

describe("a change of the payer's keys whose transaction the reader cannot name", () => {
  it("moves the search on where it can, and the call that begins at that change answers unreadable, history-gap", async () => {
    expect(outcomeOf(LEDGER.txs["N1"]!).delegate).toBeNull();
    const ref: NearRef = REF_AT;
    const query = { act: "payment" as const, finality: "final" as const };
    const first: string[] = [];
    const a = await exactNear.status(ref, watched(first), query);
    // The first call read the named change's transaction, and held the search at the change it could not name.
    expect(first).toEqual(["changes 200000001", "tx N1"]);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", search: { height: 200000019n, issued: REF_AT.position }, rangeLeft: true, foreign: [] });
    if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
    const next: string[] = [];
    const b = await exactNear.status(ref, watched(next), { ...query, search: a.search as NearCursor });
    // The call that begins at that change read the range from its block again, and met the same.
    expect(next).toEqual(["changes 200000020"]);
    expect(b).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
