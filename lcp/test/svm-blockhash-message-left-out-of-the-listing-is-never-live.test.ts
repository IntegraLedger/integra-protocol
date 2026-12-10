// A Solana payment bound by a recent blockhash still valid, read through a node whose listing of the buyer's signatures
// leaves the payment out, is never answered `instrument-live`. The read holds no state of a blockhash message: it counts
// the message unconsumed only because its search found no transaction that consumed it, and that search, a listing a
// node can answer short and say nothing of it, proves no absence (read-status rule 25). So the read never says on that
// count that the signed act can still land: its search read whole, it answers `pending`, `absence-unproven`
// (read-status rule 22; x402-exact-solana rule 6). The payments are the two sponsored payments of
// fixtures/svm-search-devnet.json, which landed and are final, read at the recording's head as a node answers while the
// payment's blockhash is still valid: `isBlockhashValid` true at the head, which no slot the read reads is 150 past, so
// the read reads no lapse. (The recording itself answers the blockhash invalid, having been made after it lapsed.)
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmReader } from "../src/internal/svm-read.js";
import { F, decoded, head, landedAt, readerFor, unnamed } from "./svm-devnet-replay.js";

const SPONSORED = F.reads.filter((r) => r.name === "sponsored");

/**
 * The recorded node, whose listing leaves the payment out, and which answers the blockhash valid at its head, as it does
 * while the blockhash is still valid: `asked` records the account of each page that would have listed the payment, and
 * `valid` each answer of `isBlockhashValid`.
 */
function omitting(payment: string, asked: string[], valid: { valid: boolean; slot: bigint }[]): SvmReader {
  const whole = readerFor([]);
  return {
    ...whole,
    async signatures(address, page) {
      const all = await whole.signatures(address, page);
      if (!all.some((e) => e.signature === payment)) return all;
      asked.push(address);
      return all.filter((e) => e.signature !== payment);
    },
    async blockhashValid() {
      const answer = { valid: true, slot: BigInt(head()) };
      valid.push(answer);
      return answer;
    },
  };
}

describe("a blockhash message the listing left out, its blockhash still valid", () => {
  it.each(SPONSORED.map((r) => [r.transaction.slice(0, 8), r] as const))(
    "payment %s: pending, absence-unproven, never instrument-live",
    async (_short, r) => {
      const ref = await unnamed(decoded(landedAt(r.transaction)), r.payee);
      // A blockhash message, with no durable nonce whose account the read could read.
      expect(ref.blockhash).toBeDefined();
      expect(ref.nonce).toBeUndefined();
      const query = { act: "payment" as const, finality: "finalized" as const, after: BigInt(r.after) };
      // Through the recorded node, which lists the payment, the search finds it.
      expect((await svmStatus(ref, readerFor([]), query)).state).toBe("settled");

      const asked: string[] = [];
      const valid: { valid: boolean; slot: bigint }[] = [];
      const status = await svmStatus(ref, omitting(r.transaction, asked, valid), query);
      // The reader was asked for the buyer's range that holds the payment, and left it out; the blockhash was answered
      // valid, and invalid at no slot 150 past that answer's, so the read read no lapse.
      expect(asked).toContain(ref.payer);
      const bound = valid.find((v) => v.valid);
      expect(bound).toBeDefined();
      expect(valid.filter((v) => !v.valid && v.slot >= bound!.slot + 150n)).toEqual([]);
      expect(status.state).toBe("pending");
      expect("reason" in status ? status.reason : undefined).not.toBe("instrument-live");
      expect(status).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [] });
    },
  );
});
