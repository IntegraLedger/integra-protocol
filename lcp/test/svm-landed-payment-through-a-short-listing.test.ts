// A payment that landed and is final, read through a Solana node whose listing of the buyer's signatures is short, never
// answers `failed`. The sponsored payment 2pNakib… of fixtures/svm-search-devnet.json landed in block 531,155,852 and is
// final: read through the recorded node, which lists it, the search alone finds it and the read answers `settled`. Here
// it is read through a node that, for one read, holds less than the ledger and says nothing of it, as a node whose
// transaction-status index has not caught up does, or one whose ledger lacks the slot: its listing omits the payment,
// renders no memo for it or lists nothing, or `getTransaction` answers it not found. The read is made at the head
// 531,155,986 with the position 531,155,834, below the block whose blockhash the payment names, and the blocks between
// are those fixtures/svm-walk-devnet.json recorded. A listing read whole through such a node proves no absence
// (read-status rule 25), and the walk of the chain's blocks, which the read makes where the listing found nothing that
// decides, meets the payment in its block: `settled`. So it does where the listing is empty, as it is for an account
// the node lists nothing of, which ends the listing as any page shorter than the 1,000 asked does. A listing that names
// the payment and whose lookup finds nothing is not read whole, and the read makes no walk.
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmReader, SvmStatus } from "../src/internal/svm-read.js";
import { F, at, decoded, landedAt, listing, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";
import { recordedAt } from "./svm-devnet-blocks.js";

const PAYMENT = F.reads[0]!;
const HEAD = 531_155_986n;
const POSITION = 531_155_834n;
const HOWS = ["listing omits the payment", "listing has no memo for it", "getTransaction answers not found", "listing is empty"] as const;
type How = (typeof HOWS)[number];

/** The recorded reader, with one thing a node that holds less than the ledger does; `served` records each time it did it. */
function lagging(how: How, payment: string, served: How[]): SvmReader {
  const whole = readerFor([]);
  return {
    ...whole,
    async transaction(signature, commitment) {
      if (how === "getTransaction answers not found" && signature === payment) {
        served.push(how);
        return { notFound: true };
      }
      return whole.transaction(signature, commitment);
    },
    async signatures(address, page) {
      const all = await whole.signatures(address, page);
      if (!all.some((e) => e.signature === payment)) return all;
      if (how === "listing is empty") {
        served.push(how);
        return [];
      }
      if (how === "listing omits the payment") {
        served.push(how);
        return all.filter((e) => e.signature !== payment);
      }
      if (how === "listing has no memo for it") {
        served.push(how);
        return all.map((e) => (e.signature === payment ? { ...e, memo: null } : e));
      }
      return all;
    },
  };
}

/**
 * The answer the rules give. A listing that omits the payment, or renders no memo for it, is read whole and finds no
 * act, and the walk meets the payment in block 531,155,852: `settled`; so does a listing with nothing on it, which the
 * read held at for ever, with no walk. A candidate the listing names and neither lookup
 * finds ends the search there (read-status rule 19): `pending`, `search-incomplete`, where a signature the listing named
 * precedes it, and `unreadable`, `history-gap`, where it is the first the listing names, the next call making the same
 * reads.
 */
function expected(how: How, payment: string): Pick<SvmStatus, "state"> & { reason: string } {
  if (how === "getTransaction answers not found") {
    return listing(F.buyer)[0]!.signature === payment ? { state: "unreadable", reason: "history-gap" } : { state: "pending", reason: "search-incomplete" };
  }
  return { state: "settled", reason: "" };
}

describe("a landed, final Solana payment read through a node whose listing is short", () => {
  it.each(HOWS)("through a node whose %s: never failed", async (how) => {
    const ref = { ...(await unnamed(decoded(landedAt(PAYMENT.transaction)), PAYMENT.payee)), position: recordedAt(POSITION) };
    const query = { act: "payment" as const, finality: "finalized" as const };
    const read = (reader: SvmReader) =>
      untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }));
    // Through the whole node the same read settles.
    expect((await read(at(readerFor([]), HEAD))).at(-1)!.state).toBe("settled");
    const served: How[] = [];
    const answers = await read(at(lagging(how, PAYMENT.transaction, served), HEAD));
    // The node held less than the ledger for this read.
    expect(served.length).toBeGreaterThan(0);
    expect(answers.some((a) => a.state === "failed")).toBe(false);
    const want = expected(how, PAYMENT.transaction);
    expect(answers.at(-1)).toMatchObject(want.state === "settled" ? { state: "settled", transaction: PAYMENT.transaction } : want);
  });
});
