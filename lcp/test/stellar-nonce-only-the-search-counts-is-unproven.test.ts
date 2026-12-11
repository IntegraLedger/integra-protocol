// The read of x402/exact/stellar/precondition: what it states of a nonce only its search counts. A nonce the event
// listing, read through, found nothing consuming answered `instrument-live`, the signed act can still land, though the
// listing proves no absence (read-status rule 22): a payment that had landed, and that the RPC left out, read as one
// that could still land. The position at issue proves nothing here: the read does not hold it to the ledger by its hash,
// and no answer of it rests on one. The issue ledger is the Stellar testnet's 6185000, its hash as Stellar RPC 30.0.1
// answered `getLedgers` at soroban-testnet.stellar.org on 2026-12-11; the RPC here is constructed.
import { describe, expect, it } from "vitest";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import type { StellarReader } from "../src/stellar.js";
import { hashOf, PAYEE, readerOf, REF, type Tx } from "./stellar-rpc.js";

const ISSUED = 6185000;
const HASH = "611f6592e15ab0bf8aae0ab2babff755ab7b5313e1d018a7644537a4d7bd77ed";
/** Another ledger's hash on the same network, that of ledger 6184235, as the same endpoint answered it. */
const ANOTHER = "b32759d5d7dc2b739f61525b895669dce76ac4df90a0cac56207f60126482dbb";
const LATEST = ISSUED + 100;
const ACT: Tx = { name: "the act", signer: "buyer", consumed: true, ledger: ISSUED + 5 };
/** The answer of a search read through that finds no act, before the entry's expiration ledger or after it. */
const unproven = { state: "pending", reason: "absence-unproven", search: { position: lastPositionOf(LATEST) }, rangeLeft: false, foreign: [] };

const rpc = (txs: readonly Tx[]): StellarReader => readerOf(txs, { latest: LATEST, oldest: ISSUED - 50 });
const read = (reader: StellarReader, hash: string, expiration = LATEST + 50) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), expiration, position: { number: ISSUED, hash } } as never,
    reader,
    { act: "agreement", finality: "finalized" } as never,
  );

describe("x402/exact/stellar/precondition: a nonce only the search counts unconsumed", () => {
  it.each([
    ["before the entry's expiration ledger", LATEST + 50],
    ["after it", LATEST - 50],
  ])("%s: absence-unproven, never instrument-live and never failed", async (_case, expiration) => {
    expect(await read(rpc([]), HASH, expiration)).toStrictEqual(unproven);
  });

  it("which the event listing leaves out though the payment landed: never instrument-live", async () => {
    const whole = rpc([ACT]);
    const unlisted: StellarReader = { ...whole, events: async (q) => ({ ...(await whole.events(q)), events: [] }) };
    expect(await read(unlisted, HASH)).toStrictEqual(unproven);
  });

  it("under a position whose ledger has another hash, proves nothing either: absence-unproven, and an act found settles", async () => {
    expect(await read(rpc([]), ANOTHER)).toStrictEqual(unproven);
    expect(await read(rpc([ACT]), ANOTHER)).toMatchObject({ state: "settled", transaction: hashOf(ACT) });
  });
});
