// The transaction that consumed the entry's nonce, met by an earlier call and carried by the search position (`found`),
// is read again by its hash once the search reads through, the range it resumes from no longer listing it. That read
// is of an item the search met before the position the call begins from, so where it fails, the search ends where the
// call began, whatever ledgers the call's pages read past it: the answer is unreadable by its reason (read-status.md
// rule 19), and an RPC that no longer holds the transaction is history-gap at the call that begins there, never pending
// at a position that moves with the head while the read never clears.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import type { StellarReader } from "../src/stellar.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { BASE, ISSUED, LATEST, PAYEE, REF, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (reader: StellarReader, search?: unknown) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), position: ISSUED } as never,
    reader,
    { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) } as never,
  ) as Promise<Record<string, unknown>>;

/** A transfer of the buyer's under H to another account, which consumed the entry's nonce: no act, its consumer. */
const TAKER: Tx = { name: "taker", signer: "buyer", consumed: true, ledger: 110, elsewhere: true };

/** The RPC of `txs` at `latest`, whose `getTransaction` of the taker answers as `answer` does, each read counted. */
function failingTaker(latest: number, answer: () => Promise<never> | Promise<unknown>, asked: string[]): StellarReader {
  const r = readerOf([TAKER], { latest });
  return {
    ...r,
    transaction: async (hash) => {
      asked.push(hash);
      return (hash === hashOf(TAKER) ? answer() : r.transaction(hash)) as never;
    },
  };
}

describe("x402/exact/stellar/precondition: a carried consumer whose read never clears", () => {
  it("is unreadable at the call that begins at it, the RPC no longer holding it: history-gap, while the head advances", async () => {
    const first = await read(readerOf([TAKER], { latest: LATEST - 20 }));
    expect(first).toMatchObject({ state: "pending", search: { position: lastPositionOf(LATEST - 20), found: hashOf(TAKER) } });
    // Its retention has passed the taker's ledger: getTransaction answers NOT_FOUND from an RPC at or past the position.
    const gone = async () => ({ status: "NOT_FOUND", oldestLedger: LATEST - 15, latestLedger: LATEST - 10 });
    const asked: string[] = [];
    const second = await read(failingTaker(LATEST - 10, gone, asked), first["search"]);
    expect(asked).toContain(hashOf(TAKER));
    expect(second).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // A later head reads more ledgers past the position, and the same read fails the same way.
    const third = await read(failingTaker(LATEST, gone, asked), first["search"]);
    expect(third).toStrictEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("is unreadable by the rejection's reason where the RPC rejects its read", async () => {
    const first = await read(readerOf([TAKER], { latest: LATEST - 20 }));
    const asked: string[] = [];
    const rejecting = async (): Promise<never> => {
      throw new ReaderError("transport", "timeout");
    };
    const second = await read(failingTaker(LATEST, rejecting, asked), first["search"]);
    expect(asked).toContain(hashOf(TAKER));
    expect(second).toStrictEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });
});
