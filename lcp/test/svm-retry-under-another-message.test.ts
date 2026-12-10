// The buyer's retry of a Solana payment, another message carrying the same H to the same payee, is the act, under
// whatever message it spends (read-status rule 7); so a listing that may have left the retry out proves no absence, and
// the walk of the chain's blocks, which the read makes where the listing found nothing that decides, meets the retry in
// its block. Replays fixtures/svm-search-devnet.json and the blocks of fixtures/svm-walk-devnet.json.
//
// Two retries, each read through the recorded node, whose listing names it, and through a node whose listing leaves it
// out and says nothing of it:
// - a message presented that never landed (constructed: another digest), and the buyer's sponsored payment 2pNakib… of
//   the recording, same H, payer and payee, as its retry: read at the head 531,155,986 with the position 531,155,834,
//   both settle on the retry in block 531,155,852, `presented` `no`;
// - the buyer's failed payment of the recording presented, and its retry (constructed: the same message with one byte of
//   its recent blockhash changed and another signature) landed with no error in block 530,741,895, two slots later: read
//   at that head with the position 530,741,892, both settle on the retry, never `transaction-failed`.
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmLanded, SvmReader } from "../src/internal/svm-read.js";
import { F, at, bytes, decoded, landedAt, landedOf, listing, readerFor, unnamed, type RpcTransaction } from "./svm-devnet-replay.js";
import { recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { untilWalked } from "./svm-chain.js";
import type { SvmStatus } from "../src/svm.js";

const SPONSORED = [F.reads[0]!];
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
  // Its own first signature, after the signature count, so its block and its lookup name it alike.
  const own = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff);
  altered.set(own, 1);
  const signature = base58.encode(own);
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
    // The retry is in the recorded block at its slot, after that block's own transactions.
    async block(slot) {
      const b = await recordedBlock(slot);
      return "noBlock" in b || slot !== retry.landed.slot ? b : { ...b, transactions: [...b.transactions, retry.landed] };
    },
  };
}

/** The read called again with each position it answers while its walk is in progress: its last answer. */
async function walked(ref: Parameters<typeof svmStatus>[0], reader: SvmReader, query: Parameters<typeof svmStatus>[2]): Promise<SvmStatus> {
  const answers = await untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }));
  return answers.at(-1)!;
}

describe("the buyer's retry under another message", () => {
  it.each(SPONSORED.map((r) => [r.transaction.slice(0, 8), r] as const))(
    "a message presented that never landed, and the retry %s that landed: settled on the retry, through a listing that leaves it out as through one that names it",
    async (_short, r) => {
      const landed = landedAt(r.transaction);
      // The message presented: another digest, the same buyer, H, payee and blockhash bound.
      const ref = { ...(await unnamed(decoded(landed), r.payee)), digest: `0x${"00".repeat(31)}01` as const, position: recordedAt(531_155_834n) };
      const query = { act: "payment" as const, finality: "finalized" as const };
      const looked: string[] = [];
      expect(await svmStatus(ref, at(readerFor(looked), 531_155_986n), query)).toMatchObject({ state: "settled", transaction: r.transaction, presented: "no" });
      expect(looked).toContain(r.transaction);
      const served = { pages: 0 };
      const hole = await walked(ref, at(leavingOut(readerFor([]), r.transaction, served), 531_155_986n), query);
      expect(served.pages).toBeGreaterThan(0);
      expect(hole).toMatchObject({ state: "settled", transaction: r.transaction, position: landed.slot === undefined ? undefined : BigInt(landed.slot), presented: "no" });
    },
  );

  it("the buyer's failed payment presented, and its retry that landed: settled on the retry, never transaction-failed, through a listing that leaves it out as through one that names it", async () => {
    const landed = landedAt(FAILED.transaction);
    const ref = { ...(await unnamed(decoded(landed), FAILED.payee)), position: recordedAt(530_741_892n) };
    const memo = listing(ref.payer).find((e) => e.signature === FAILED.transaction)!.memo;
    const retry = retryOf(landed);
    const query = { act: "payment" as const, finality: "finalized" as const };
    const head = 530_741_895n;
    const looked: string[] = [];
    expect(await svmStatus(ref, at(withRetry(retry, memo, looked), head), query)).toMatchObject({
      state: "settled",
      transaction: retry.signature,
      finality: "finalized",
      presented: "no",
    });
    expect(looked).toEqual(expect.arrayContaining([FAILED.transaction, retry.signature]));
    const served = { pages: 0 };
    const holeLooked: string[] = [];
    const hole = await walked(ref, at(leavingOut(withRetry(retry, memo, holeLooked), retry.signature, served), head), query);
    expect(served.pages).toBeGreaterThan(0);
    // The listing met the failed payment alone; the walk met the retry in its block.
    expect(holeLooked).toEqual([FAILED.transaction]);
    expect(hole).toMatchObject({ state: "settled", transaction: retry.signature, position: head, presented: "no" });
  });
});
