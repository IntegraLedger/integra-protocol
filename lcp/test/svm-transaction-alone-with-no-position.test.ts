// A payment presented as a transaction alone, which the read finds nowhere (the Solana read's history; read-status rules
// 18 and 23). Over Solana devnet's recorded listing of the buyer's account (fixtures/svm-search-devnet.json) and its
// recorded blocks (fixtures/svm-walk-devnet.json), read at head 531,155,986; the transaction presented is a signature of
// 64 bytes of 9, constructed, which no lookup finds. Such a payment holds no message, so the read cannot read its value.
// Given no position, the read has no start for a search to prove absence from: it lists the buyer's account to the end
// the node lists, which shows no history and proves no absence, and makes no walk, so the absence it would state is
// unproven, `pending`, `absence-unproven`, its range read to the head (read-status rule 18). The read answered
// `unreadable`, `history-gap`. Given one, the listing reaches it, and the walk read whole shows the history: `pending`,
// `not-found`.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { keyString } from "../src/internal/svm.js";
import { recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PRESENTED = keyString(new Uint8Array(64).fill(9));
const ref: SvmRef = { network: F.network, transaction: PRESENTED, payer: F.buyer, h: `0x${"ab".repeat(32)}`, payee: F.reads[0]!.payee };
const reader: SvmReader = (() => {
  const inner: SvmReader = { ...at(readerFor([]), 531_155_986n), block: recordedBlock };
  return { ...inner, transaction: async (s, c) => (s === PRESENTED ? { notFound: true } : inner.transaction(s, c)) };
})();

describe("a payment presented as a transaction alone, found nowhere", () => {
  it("its reference stating no position: the listing read to its end proves no absence, so pending, absence-unproven, never history-gap or not-found", async () => {
    expect(await svmStatus(ref, reader, { act: "payment", finality: "finalized" })).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      foreign: [],
    });
  });

  it("its reference stating a position: the listing reaches it and the walk, read whole, shows the history, so pending, not-found", async () => {
    const query = { act: "payment" as const, finality: "finalized" as const };
    const stated: SvmRef = { ...ref, position: recordedAt(531_155_834n) };
    const answers = await untilWalked<SvmStatus>((search) => svmStatus(stated, reader, search === undefined ? query : { ...query, search: search as never }));
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "not-found" });
  });
});
