// The change that consumed the value, which the search position carries, read again by its transaction through a node
// that no longer gives that transaction (the profile x402-exact-near-memo, rule 8; read-status rule 19). The position
// carries the change because the range it resumes from no longer lists it, so the next call reads its transaction
// again by its hash. A node that has dropped the transaction from the history it keeps answers it unknown: the read
// kept the change carried and read on, the value read consumed with its transaction not found, `pending`,
// `search-incomplete`, at a position capped at the final height and moving on with it, at every call for ever. The
// carried read that fails ends the read at the position the call began from, `history-gap`.
import { describe, expect, it } from "vitest";
import { exactNear, type NearCursor, type NearReader } from "../src/near.js";
import { ledgerReader, REF, type LedgerJson } from "./read-kit/forms/near.js";

const SIGNED = REF.nonce;
/**
 * A node at final height `final`, its latest head 5 blocks above, the reference's key's nonce at the signed one at both,
 * carried there at 200000010 by the payer's own transaction with that key, which carries no H; the node gives that
 * transaction where `gives` is true, and answers it unknown, as a node that has dropped it does, where not.
 */
const ledgerAt = (final: bigint, gives: boolean): LedgerJson => ({
  final: final.toString(),
  latest: (final + 5n).toString(),
  key: { final: { nonce: SIGNED, blockHeight: final.toString() }, optimistic: { nonce: SIGNED, blockHeight: (final + 5n).toString() } },
  changes: [{ account: REF.payer, height: "200000010", publicKey: REF.publicKey, nonce: SIGNED, transaction: { hash: "C1", signer: REF.payer } }],
  txs: gives
    ? {
        C1: {
          status: "FINAL",
          transaction: { signerId: REF.payer, publicKey: REF.publicKey, nonce: SIGNED, receiverId: REF.payer, actions: [null] },
          delegate: null,
          receipts: [{ id: "C1-own", executor: REF.payer, outcome: "success", height: "200000010" }],
        },
      }
    : {},
});

/** The reader over a node, each transaction it is asked for recorded. */
function watched(l: LedgerJson, asked: string[]): NearReader {
  const base = ledgerReader(l, REF.payer, REF.publicKey);
  return { ...base, txStatus: async (hash, signer) => (asked.push(hash), base.txStatus(hash, signer)) };
}

describe("the change that consumed the value, carried by the search position, that the node no longer gives", () => {
  it("ends the read at the call that begins at the position carrying it, unreadable, history-gap, as the head moves on", async () => {
    const query = { act: "payment" as const, finality: "final" as const, after: 200000000n };
    const first: string[] = [];
    const a = await exactNear.status(REF, watched(ledgerAt(200000050n, true), first), query);
    // The first call read the change's transaction and carried it in its position.
    expect(first).toContain("C1");
    expect(a).toMatchObject({ state: "pending", search: { consumed: { height: 200000010n, transaction: { hash: "C1" } } } });
    if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
    for (const final of [200000060n, 200000070n]) {
      const asked: string[] = [];
      const b = await exactNear.status(REF, watched(ledgerAt(final, false), asked), { ...query, search: a.search as NearCursor });
      // Each later call, through a node that no longer gives it and whose head moved on, read the carried transaction.
      expect(asked).toEqual(["C1"]);
      expect([final, b]).toEqual([final, { state: "unreadable", reason: "history-gap", foreign: [] }]);
    }
  });
});
