// A Solana payment bound by a recent blockhash, read with no position at issue through a node whose listing of the buyer's
// signatures leaves the payment out, is never answered `instrument-live`. With no position the read makes no walk of the
// chain's blocks, which needs a block to start above: it counts the message unconsumed only because its listing found no
// transaction that consumed it, and that listing, which a node can answer short and say nothing of, proves no absence
// (read-status rule 25). So the read never says on that count that the signed act can still land: its listing read to
// its end, it answers `pending`, `absence-unproven` (read-status rule 22; x402-exact-solana rule 6). The payments are the
// two sponsored payments of fixtures/svm-search-devnet.json, which landed and are final.
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmReader } from "../src/internal/svm-read.js";
import { F, decoded, landedAt, readerFor, unnamed } from "./svm-devnet-replay.js";

const SPONSORED = F.reads.filter((r) => r.name === "sponsored");

/** The recorded node, whose listing leaves the payment out: `asked` records the account of each page that would have listed it. */
function omitting(payment: string, asked: string[]): SvmReader {
  const whole = readerFor([]);
  return {
    ...whole,
    async signatures(address, page) {
      const all = await whole.signatures(address, page);
      if (!all.some((e) => e.signature === payment)) return all;
      asked.push(address);
      return all.filter((e) => e.signature !== payment);
    },
  };
}

describe("a blockhash message the listing left out, read with no position at issue", () => {
  it.each(SPONSORED.map((r) => [r.transaction.slice(0, 8), r] as const))(
    "payment %s: pending, absence-unproven, never instrument-live",
    async (_short, r) => {
      const ref = await unnamed(decoded(landedAt(r.transaction)), r.payee);
      // A blockhash message, with no durable nonce whose account the read could read.
      expect(ref.blockhash).toBeDefined();
      expect(ref.nonce).toBeUndefined();
      const query = { act: "payment" as const, finality: "finalized" as const };
      // Through the recorded node, which lists the payment, the search finds it.
      expect((await svmStatus(ref, readerFor([]), query)).state).toBe("settled");

      const asked: string[] = [];
      const status = await svmStatus(ref, omitting(r.transaction, asked), query);
      // The reader was asked for the buyer's range that holds the payment, and left it out.
      expect(asked).toContain(ref.payer);
      expect(status.state).toBe("pending");
      expect("reason" in status ? status.reason : undefined).not.toBe("instrument-live");
      expect(status).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [] });
    },
  );
});
