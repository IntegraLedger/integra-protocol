// The read of x402/exact/stellar/precondition: what it states of a nonce only its search counts, and the position at
// issue held to the ledger by its hash. A nonce the event listing, read through, found nothing consuming answered
// `instrument-live`, the signed act can still land, though the listing proves no absence (read-status rule 22); and no
// read held the position's hash to the ledger (rule 4). The issue ledger is the Stellar testnet's 6185000, its hash as
// Stellar RPC 30.0.1 answered `getLedgers` at soroban-testnet.stellar.org on 2026-12-11 (`ledgers[0].hash`, the SHA-256
// of its `headerXdr`'s header); the RPC that serves it here, and everything above it, is constructed.
import { describe, expect, it } from "vitest";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { ReaderError } from "../src/evm.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import type { StellarReader } from "../src/stellar.js";
import { hashOf, PAYEE, readerOf, REF, type Tx } from "./stellar-rpc.js";

const ISSUED = 6185000;
const HASH = "611f6592e15ab0bf8aae0ab2babff755ab7b5313e1d018a7644537a4d7bd77ed";
/** Another ledger's hash on the same network, that of ledger 6184235, as the same endpoint answered it. */
const ANOTHER = "b32759d5d7dc2b739f61525b895669dce76ac4df90a0cac56207f60126482dbb";
const LATEST = ISSUED + 100;
const ACT: Tx = { name: "the act", signer: "buyer", consumed: true, ledger: ISSUED + 5 };
const mismatch = { state: "unreadable", reason: "position-mismatch", foreign: [] };
/** The answer of a search read through that finds no act, before the entry's expiration ledger or after it. */
const unproven = { state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST) }, rangeLeft: false, foreign: [] };

/** The RPC, the ledgers it was asked the hash of in `asked`, and the hash it answers. */
function rpc(txs: readonly Tx[], asked: number[] = [], answer: () => Promise<string | null> = async () => HASH): StellarReader {
  return {
    ...readerOf(txs, { latest: LATEST, oldest: ISSUED - 50 }),
    ledgerHash: async (sequence) => {
      asked.push(sequence);
      return answer();
    },
  };
}
const read = (reader: StellarReader, hash: string, over: { expiration?: number; search?: unknown } = {}) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), expiration: over.expiration ?? LATEST + 50, position: { number: ISSUED, hash } } as never,
    reader,
    { act: "agreement", finality: "finalized", ...(over.search === undefined ? {} : { search: over.search }) } as never,
  );

describe("x402/exact/stellar/precondition: a nonce only the search counts unconsumed", () => {
  it.each([
    ["before the entry's expiration ledger", LATEST + 50],
    ["after it", LATEST - 50],
  ])("%s: absence-unproven, never instrument-live and never failed", async (_case, expiration) => {
    expect(await read(rpc([]), HASH, { expiration })).toStrictEqual(unproven);
  });

  it("which the event listing leaves out though the payment landed: never instrument-live", async () => {
    const whole = rpc([ACT]);
    const unlisted: StellarReader = { ...whole, events: async (q) => ({ ...(await whole.events(q)), events: [] }) };
    expect(await read(unlisted, HASH)).toStrictEqual(unproven);
  });
});

describe("x402/exact/stellar/precondition: the position at issue held to the ledger by its hash", () => {
  it("another hash: position-mismatch, never pending", async () => {
    const asked: number[] = [];
    expect(await read(rpc([], asked), ANOTHER)).toStrictEqual(mismatch);
    expect(asked).toStrictEqual([ISSUED]);
  });

  it("another hash, the act landed: settled, with no ledger asked", async () => {
    const asked: number[] = [];
    expect(await read(rpc([ACT], asked), ANOTHER)).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
    expect(asked).toStrictEqual([]);
  });

  it.each<[string, () => Promise<string | null>]>([
    ["the RPC does not hold the ledger", async () => null],
    ["the call fails", async () => Promise.reject(new ReaderError("transport"))],
  ])("%s: the answer stands, no absence resting on the position", async (_case, answer) => {
    expect(await read(rpc([], [], answer), HASH)).toStrictEqual(unproven);
  });

  it("is asked on the call that begins the search, and by no call that reads it on", async () => {
    const asked: number[] = [];
    expect(await read(rpc([], asked), HASH, { search: { position: lastPositionOf(LATEST - 10) } })).toStrictEqual(unproven);
    expect(asked).toStrictEqual([]);
  });
});
