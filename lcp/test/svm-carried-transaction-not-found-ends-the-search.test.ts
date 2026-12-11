// read-status rule 19: a search position carries, beside the range the search resumes, what the next call reads apart
// from it; a read of such a carried item that fails, where the position given holds it, ends the search at the position
// the call began from, however far the search moved on elsewhere, since the next call would make that read again and
// end where this one did. The Solana handle carries in `met` the transactions an earlier pass met that the answer rests
// on, which the next pass looks up by signature. A `met` transaction that neither lookup finds was answered `pending`,
// `search-incomplete`, wherever the pass's ranges moved on or held with no reason: the next call carried it again, and
// a node that never holds it held the read `pending` without the reason.
//
// The payments are the two sponsored payments of fixtures/svm-search-devnet.json, read through the recorded node with a
// handle carrying, in `met`, a signature the node does not hold; the handle has no `head`, so the pass reads the whole
// listing, from the head down, and moves the search on.
import { base58 } from "@scure/base";
import { checkOf, forOf } from "../src/internal/svm-read.js";
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmReader } from "../src/internal/svm-read.js";
import { F, decoded, landedAt, readerFor, unnamed } from "./svm-devnet-replay.js";

const SPONSORED = F.reads.filter((r) => r.name === "sponsored");
/** A transaction signature the recorded node does not hold. */
const CARRIED = base58.encode(new Uint8Array(64).fill(7));

/**
 * The recorded node: its lookups of `CARRIED` answer not found, each recorded in `asked`; its listing leaves the
 * payment out where `omit` is set.
 */
function node(payment: string, omit: boolean, asked: string[]): SvmReader {
  const whole = readerFor([]);
  return {
    ...whole,
    async transaction(signature, commitment) {
      if (signature !== CARRIED) return whole.transaction(signature, commitment);
      asked.push(commitment);
      return { notFound: true };
    },
    async signatures(address, page) {
      const all = await whole.signatures(address, page);
      return omit ? all.filter((e) => e.signature !== payment) : all;
    },
  };
}

describe("a Solana handle carrying a transaction in met that the node does not hold", () => {
  it.each(SPONSORED.map((r) => [r.transaction.slice(0, 8), r] as const))(
    "payment %s: unreadable, history-gap, at the handle given, though the ranges moved on; an act the pass finds decides",
    async (_short, r) => {
      // The reference states the read's position at issue, the recorded block at that slot.
      const ref = { ...(await unnamed(decoded(landedAt(r.transaction)), r.payee)), position: { number: BigInt(r.after), hash: r.hash } };
      // The handle, bound to this payment.
      const carrying = { met: [CARRIED], for: forOf(ref) };
      const query = { act: "payment" as const, finality: "finalized" as const, search: { ...carrying, check: checkOf(carrying) } };

      const asked: string[] = [];
      const a = await svmStatus(ref, node(r.transaction, true, asked), query);
      expect(a).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
      // The carried transaction was asked for, and neither lookup found it.
      expect(asked.length).toBeGreaterThan(0);

      // The same read through a listing that holds the payment: the act read decides, settled.
      const found: string[] = [];
      expect(await svmStatus(ref, node(r.transaction, false, found), query)).toMatchObject({ state: "settled", transaction: r.transaction });
      expect(found.length).toBeGreaterThan(0);
    },
  );
});
