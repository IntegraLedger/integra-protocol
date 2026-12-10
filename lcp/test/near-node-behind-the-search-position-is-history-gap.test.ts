// A node behind the search position given: an earlier call, through a node ahead of it, read the payer's key changes to
// a final height above this node's latest head, as a lagging node behind a load balancer answers. The search read
// nothing, and its position, capped at this node's final height, went back below the one given: the next call read
// again from there to this node's head and went back again, `pending`, `search-incomplete`, for as long as the node
// stayed behind, for ever where it never catches up. Under read-status rule 19 an answer that shows the node does not
// hold what the read asks ends the search, and where that is at the position the call began from the answer is
// `unreadable`, `history-gap`.
import { describe, expect, it } from "vitest";
import { exactNear, type NearCursor, type NearReader } from "../src/near.js";
import { ledgerReader, REF, type LedgerJson } from "./read-kit/forms/near.js";

const KEY2 = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
/**
 * A node whose final and latest heights are `final` and `latest`, the payer's key's nonce below the signed one at both,
 * past max_block_height, and the payer's own transaction with a second key at 200000010.
 */
const ledgerAt = (final: string, latest: string): LedgerJson => ({
  final,
  latest,
  key: { final: { nonce: "100", blockHeight: final }, optimistic: { nonce: "100", blockHeight: latest } },
  changes: [{ account: REF.payer, height: "200000010", publicKey: KEY2, nonce: "7", transaction: { hash: "N1", signer: REF.payer } }],
  txs: {
    N1: {
      status: "FINAL",
      transaction: { signerId: REF.payer, publicKey: KEY2, nonce: "7", receiverId: REF.payer, actions: [null] },
      delegate: null,
      receipts: [{ id: "N1-own", executor: REF.payer, outcome: "success", height: "200000010" }],
    },
  },
});

/** The reader over a node, each read it is asked recorded. */
function watched(l: LedgerJson, asked: string[]): NearReader {
  const base = ledgerReader(l, REF.payer, REF.publicKey);
  return {
    ...base,
    accessKeyNonce: async (account, key, finality) => (asked.push(`key ${finality}`), base.accessKeyNonce(account, key, finality)),
    accountKeyChanges: async (account, from, to) => (asked.push(`changes ${from}`), base.accountKeyChanges(account, from, to)),
  };
}

describe("a node behind the search position given", () => {
  it("answers unreadable, history-gap, at the call that begins at a position above its latest head", async () => {
    const query = { act: "payment" as const, finality: "final" as const, after: 200000000n };
    // Through the node ahead, final at 200000070, the search reads to its latest head and answers its final height.
    const ahead: string[] = [];
    const a = await exactNear.status(REF, watched(ledgerAt("200000070", "200000075"), ahead), query);
    expect(ahead).toContain("changes 200000001");
    expect(a).toMatchObject({ state: "pending", search: { height: 200000070n } });
    if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
    // Through a node behind it, its latest head at 200000068.
    const behind: string[] = [];
    const b = await exactNear.status(REF, watched(ledgerAt("200000066", "200000068"), behind), { ...query, search: a.search as NearCursor });
    expect(behind).toEqual(["key final", "key optimistic"]);
    expect(b).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
