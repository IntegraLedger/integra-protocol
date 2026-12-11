// Each Stellar read that takes a transaction's envelope from getTransaction by its hash holds the envelope to that hash:
// a node names a transaction by the SHA-256 of its signature payload over the network (stellar-base's
// `TransactionBase.hash`), so an envelope that hashes elsewhere is another transaction's, which an endpoint, a proxy or a
// batched answer matched to another request can give. Here the constructed RPC of stellar-rpc.ts answers one real
// envelope of its ledger under another transaction's hash: the search's candidate, the consumer a position carries, and
// the recovery of H each refuse it as out of the reader's form, and each takes the transaction's own envelope.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { TransactionEnvelopeWire } from "@stellar/stellar-sdk/xdr";
import { lastPositionOf } from "../src/internal/stellar-position.js";
import { stellarPosition, stellarRecover, type StellarReader } from "../src/stellar.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { BASE, ISSUED, LATEST, PAYEE, REF, V, envelopeOf, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (reader: StellarReader, search?: unknown) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), position: ISSUED } as never,
    reader,
    { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) } as never,
  ) as Promise<Record<string, unknown>>;

/** The buyer's payment under H, which consumed the entry's nonce. */
const ACT: Tx = { name: "act", signer: "buyer", consumed: true, ledger: 110 };
/** A transfer of the buyer's under H to another account, which did not consume it. */
const ELSE: Tx = { name: "else", signer: "buyer", consumed: false, ledger: 110, elsewhere: true };
/** A transfer of the buyer's under H to another account, which consumed it: no act, the nonce's consumer. */
const TAKER: Tx = { name: "taker", signer: "buyer", consumed: true, ledger: 110, elsewhere: true };

/** The RPC of `txs`, whose getTransaction answers `envelope` under `hash`, with the ledger of `at`. */
function swapped(txs: readonly Tx[], hash: string, envelope: string, at: Tx, latest = LATEST): StellarReader {
  const r = readerOf(txs, { latest });
  return {
    ...r,
    transaction: async (h) =>
      h === hash ? { status: "SUCCESS", envelopeXdr: envelope, ledger: at.ledger, applicationOrder: 1, oldestLedger: BASE, latestLedger: latest } : r.transaction(h),
  };
}

describe("x402/exact/stellar/precondition: an envelope of another transaction under a transaction's hash", () => {
  it("the stellar-sdk hash of each envelope is the hash the RPC names it by, and the two differ", () => {
    for (const t of [ACT, ELSE, TAKER]) {
      expect(Buffer.from(TransactionBuilder.fromXDR(envelopeOf(t), Networks.TESTNET).hash()).toString("hex")).toBe(hashOf(t));
    }
    expect(new Set([ACT, ELSE, TAKER].map((t) => hashOf(t))).size).toBe(3);
  });

  it("the search's candidate: the act's envelope under the hash of the transfer elsewhere holds the search at it, then is unparseable", async () => {
    expect(await read(readerOf([ELSE]))).toMatchObject({ state: "pending", reason: "absence-unproven" });
    const rpc = swapped([ELSE], hashOf(ELSE), envelopeOf(ACT), ELSE);
    // The search moved on to the candidate's position and ends there; the call that begins there reads it again.
    const first = await read(rpc);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { position: stellarPosition(ELSE.ledger, 1) } });
    expect(await read(rpc, first["search"])).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });

  it("the consumer a position carries: another envelope under its hash, read again, is out of form, unparseable", async () => {
    const first = await read(readerOf([TAKER], { latest: LATEST - 20 }));
    expect(first).toMatchObject({ state: "pending", search: { position: lastPositionOf(LATEST - 20), found: hashOf(TAKER) } });
    const search = first["search"];
    expect(await read(readerOf([TAKER]), search)).toMatchObject({ state: "pending", search: { found: hashOf(TAKER) } });
    expect(await read(swapped([TAKER], hashOf(TAKER), envelopeOf(ACT), TAKER), search)).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });

  it("the recovery of H: a transaction's own envelope gives H, and another's, carrying another H, is stellar/unreadable", async () => {
    // The transfer elsewhere, its signed payload carrying SHA-256("other") in H's place.
    const env = xdr.TransactionEnvelope.fromXdr(envelopeOf(ELSE), "base64").toXdrObject() as TransactionEnvelopeWire;
    if (env.type !== 2 || env.v1.tx.cond.type !== 2) throw new Error("not a v1 envelope with a precondition");
    const signer = env.v1.tx.cond.v2.extraSigners[0]!;
    if (signer.type !== 3) throw new Error("no signed payload");
    createHash("sha256").update("other").digest().copy(signer.ed25519SignedPayload.payload, 0);
    const another = xdr.TransactionEnvelope.fromXdrObject(env).toXdr("base64");
    const input = { network: "stellar:testnet" as const, tx: hashOf(ACT), option: V.fixed.option };
    expect(await stellarRecover(input, readerOf([ACT]))).toBe(V.fixed.H);
    expect(await stellarRecover(input, swapped([ACT], hashOf(ACT), another, ACT))).toEqual({ refused: true, code: "stellar/unreadable" });
  });
});
