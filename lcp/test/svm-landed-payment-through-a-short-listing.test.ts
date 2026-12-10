// A payment that landed and is final, read through a Solana node whose listing of the buyer's signatures is short, never
// answers `failed`. The two sponsored payments of fixtures/svm-search-devnet.json landed and are final: read through the
// recorded node, which lists each, the search alone finds each and the read answers `settled`. Here the same payments are
// read through a node that, for one read, holds less than the ledger and says nothing of it, as a node whose
// transaction-status index has not caught up does, or one whose ledger lacks the slot: its listing omits the payment,
// renders no memo for it or lists nothing, or `getTransaction` answers it not found. Each read is made as the payment is
// presented, later (the node's head past the recording's and the blockhash answered invalid there), and again later
// with the bound the first read kept (`validAt`), where the blockhash's lapse is read. A search read whole through such a
// listing proves no absence (read-status rule 25, the Solana profiles' read): where the lapse is read it answers
// `pending`, `absence-unproven`, never `failed`, `instrument-unused`; and where it is not, the blockhash message, counted
// unconsumed only from that search, answers `pending`, `absence-unproven`, never `instrument-live` (read-status rule 22).
import { describe, expect, it } from "vitest";
import { svmStatus } from "../src/svm.js";
import type { SvmReader, SvmStatus } from "../src/internal/svm-read.js";
import { F, decoded, landedAt, later, listing, readerFor, unnamed } from "./svm-devnet-replay.js";

const SPONSORED = F.reads.filter((r) => r.name === "sponsored");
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

type Read = "as presented" | "later" | "later, with the bound the first read kept";
const READS: readonly Read[] = ["as presented", "later", "later, with the bound the first read kept"];

/**
 * The answer the rules give. A listing that omits the payment, or renders no memo for it, is read whole and finds no
 * act: the read counts the blockhash message unconsumed only from that search, which proves no absence, so it is not
 * read unconsumed: `absence-unproven`, never `instrument-live`, where it reads no lapse (no bound held, the blockhash
 * answered invalid at `confirmed` from the first), and `absence-unproven` where it reads the lapse, never `failed`
 * (read-status rules 22, 24, 25). A candidate the listing names and neither lookup finds ends
 * the search there (read-status rule 19): `pending`, `search-incomplete`, where a signature the listing named precedes
 * it, and `unreadable`, `history-gap`, where it is the first the listing names, the next call making the same reads. A
 * listing with nothing on it shows no end: `pending`, `search-incomplete`.
 */
function expected(how: How, payment: string): Pick<SvmStatus, "state"> & { reason: string } {
  if (how === "listing is empty") return { state: "pending", reason: "search-incomplete" };
  if (how === "getTransaction answers not found") {
    return listing(F.buyer)[0]!.signature === payment ? { state: "unreadable", reason: "history-gap" } : { state: "pending", reason: "search-incomplete" };
  }
  return { state: "pending", reason: "absence-unproven" };
}

describe("a landed, final Solana payment read through a node whose listing is short", () => {
  it.each(SPONSORED.flatMap((r) => READS.flatMap((read) => HOWS.map((how) => [r.transaction.slice(0, 8), read, how, r] as const))))(
    "payment %s, read %s, through a node whose %s: never failed",
    async (_short, read, how, r) => {
      const landed = landedAt(r.transaction);
      const ref = await unnamed(decoded(landed), r.payee);
      const search = read === "later, with the bound the first read kept" ? { validAt: (BigInt(landed.slot) - 10n).toString() } : undefined;
      const query = { act: "payment" as const, finality: "finalized" as const, after: BigInt(r.after), ...(search === undefined ? {} : { search }) };
      const wrap = (inner: SvmReader) => (read === "as presented" ? inner : later(inner));
      // Through the whole node the same read settles.
      expect((await svmStatus(ref, wrap(readerFor([])), query)).state).toBe("settled");
      const served: How[] = [];
      const status = await svmStatus(ref, wrap(lagging(how, r.transaction, served)), query);
      // The node held less than the ledger for this read.
      expect(served.length).toBeGreaterThan(0);
      expect(status.state).not.toBe("failed");
      expect(status).toMatchObject(expected(how, r.transaction));
    },
  );
});
