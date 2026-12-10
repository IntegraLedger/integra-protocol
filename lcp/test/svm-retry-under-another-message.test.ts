// The buyer's retry of a Solana payment, another message carrying the same H to the same payee, is the act, under
// whatever message it spends (read-status rule 7); so a search that may have left the retry out proves no absence, and
// the read never answers `failed` for the message presented. Replays fixtures/svm-search-devnet.json.
//
// Two retries, each read through the recorded node, whose listing names it, and through a node whose listing leaves it
// out and says nothing of it:
// - a message presented that never landed, its blockhash lapsed, and the buyer's sponsored payment of the recording,
//   same H, payer and payee, as its retry under another blockhash: the whole listing settles on the retry, `presented`
//   `no`; the listing that leaves it out would answer `instrument-unused`, and answers `pending`, `absence-unproven`;
// - the buyer's failed payment of the recording presented, and its retry, the same message with one byte of its recent
//   blockhash changed, so another message and another signature, landed with no error two slots later: the whole
//   listing settles on the retry; the listing that leaves it out would answer `transaction-failed`, and answers
//   `pending`, `absence-unproven`.
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmLanded, SvmReader } from "../src/internal/svm-read.js";
import { F, bytes, decoded, landedAt, landedOf, later, listing, readerFor, unnamed, type RpcTransaction } from "./svm-devnet-replay.js";

const SPONSORED = F.reads.filter((r) => r.name === "sponsored");
const FAILED = F.reads.find((r) => r.name === "failed")!;

/** The recorded reader, its listing leaving `payment` out; `served` counts the pages it left it out of. */
function leavingOut(inner: SvmReader, payment: string, served: { pages: number }): SvmReader {
  return {
    ...inner,
    async signatures(address, page) {
      const all = await inner.signatures(address, page);
      if (all.some((e) => e.signature === payment)) served.pages++;
      return all.filter((e) => e.signature !== payment);
    },
  };
}

/** The retry of a recorded transaction: its wire with one byte of its recent blockhash changed, landed with no error two slots later. */
function retryOf(r: RpcTransaction): { landed: SvmLanded; signature: string } {
  const tx = decoded(r);
  const wire = bytes(r.transaction[0]);
  let at = -1;
  for (let i = 0; i + 32 <= wire.length && at < 0; i++) if (tx.blockhash.every((b, j) => wire[i + j] === b)) at = i;
  if (at < 0) throw new Error("the blockhash is not in the wire");
  const altered = Uint8Array.from(wire);
  altered[at] = altered[at]! ^ 0x01;
  const signature = base58.encode(Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff));
  return { landed: { ...landedOf(r), wire: altered, err: null, slot: BigInt(r.slot) + 2n }, signature };
}

/** The recorded reader with the retry landed, listed with `memo` on the first page of the buyer's account; `looked` records each lookup. */
function withRetry(retry: { landed: SvmLanded; signature: string }, memo: string | null, looked: string[]): SvmReader {
  const inner = readerFor(looked);
  return {
    ...inner,
    async transaction(signature, commitment) {
      if (signature === retry.signature) {
        looked.push(signature);
        return retry.landed;
      }
      return inner.transaction(signature, commitment);
    },
    async signatures(address, page) {
      const all = await inner.signatures(address, page);
      if (page.before !== undefined) return all;
      const entry = { signature: retry.signature, slot: retry.landed.slot!, memo };
      const i = all.findIndex((e) => e.slot < entry.slot);
      return i < 0 ? [...all, entry] : [...all.slice(0, i), entry, ...all.slice(i)];
    },
  };
}

describe("the buyer's retry under another message", () => {
  it.each(SPONSORED.map((r) => [r.transaction.slice(0, 8), r] as const))(
    "a message presented that never landed, its blockhash lapsed, and the retry %s that landed: settled on the retry, and never instrument-unused through a listing that leaves it out",
    async (_short, r) => {
      const landed = landedAt(r.transaction);
      // The message presented: another digest, the same buyer, H, payee and blockhash bound.
      const ref = { ...(await unnamed(decoded(landed), r.payee)), digest: `0x${"00".repeat(31)}01` as const };
      const query = {
        act: "payment" as const,
        finality: "finalized" as const,
        after: BigInt(r.after),
        search: { validAt: (BigInt(landed.slot) - 10n).toString() },
      };
      const looked: string[] = [];
      expect(await svmStatus(ref, later(readerFor(looked)), query)).toMatchObject({ state: "settled", transaction: r.transaction, presented: "no" });
      expect(looked).toContain(r.transaction);
      const served = { pages: 0 };
      const hole = await svmStatus(ref, later(leavingOut(readerFor([]), r.transaction, served)), query);
      expect(served.pages).toBeGreaterThan(0);
      expect(hole).toEqual({ state: "pending", reason: "absence-unproven", search: query.search, foreign: [] });
    },
  );

  it("the buyer's failed payment presented, and its retry that landed: settled on the retry, and never transaction-failed through a listing that leaves it out", async () => {
    const landed = landedAt(FAILED.transaction);
    const ref = await unnamed(decoded(landed), FAILED.payee);
    const memo = listing(ref.payer).find((e) => e.signature === FAILED.transaction)!.memo;
    const retry = retryOf(landed);
    const query = { act: "payment" as const, finality: "finalized" as const, after: BigInt(FAILED.after) };
    const looked: string[] = [];
    expect(await svmStatus(ref, withRetry(retry, memo, looked), query)).toMatchObject({
      state: "settled",
      transaction: retry.signature,
      finality: "finalized",
      presented: "no",
    });
    expect(looked).toEqual(expect.arrayContaining([FAILED.transaction, retry.signature]));
    const served = { pages: 0 };
    const holeLooked: string[] = [];
    const hole = await svmStatus(ref, leavingOut(withRetry(retry, memo, holeLooked), retry.signature, served), query);
    expect(served.pages).toBeGreaterThan(0);
    // The failed payment was met, and the retry never: the blockhash answered invalid at `confirmed`, the read holds no bound.
    expect(holeLooked).toEqual([FAILED.transaction]);
    expect(hole).toEqual({ state: "pending", reason: "absence-unproven", foreign: [] });
  });
});
