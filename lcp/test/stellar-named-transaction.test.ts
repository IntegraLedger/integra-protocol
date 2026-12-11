// The read of x402/exact/stellar/precondition where the reference names the transaction the caller submitted
// (`StellarLanded.transaction`, the profile x402-exact-stellar-precondition.md, rule 18), on the constructed Stellar
// RPC of stellar-rpc.ts. Each expected answer is the profile's rule 18 and read-status.md's rules 7, 14 and 15.
import { describe, expect, it } from "vitest";
import type { StellarReader } from "../src/stellar.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";
import { ISSUED, PAYEE, REF, hashOf, readerOf, type Tx } from "./stellar-rpc.js";

const read = (txs: readonly Tx[], transaction?: string, others?: readonly { transaction: string }[]) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), position: ISSUED, ...(transaction === undefined ? {} : { transaction }) } as never,
    readerOf(txs),
    { act: "payment", finality: "finalized", ...(others === undefined ? {} : { others }) } as never,
  ) as Promise<Record<string, unknown>>;

/** The buyer's first payment under H, which did not consume the reference's entry nonce. */
const FIRST: Tx = { name: "first", signer: "buyer", consumed: false, ledger: 110 };
/** The caller's own submission, which consumed it. */
const OWN: Tx = { name: "own", signer: "buyer", consumed: true, ledger: 120 };
/** A transaction carrying H under the payee's key, which did not consume it. */
const PAYEES: Tx = { name: "payees", signer: "payee", consumed: false, ledger: 115 };
/** A payer's transaction under H that the caller gives as another of its own. */
const GIVEN: Tx = { name: "given", signer: "buyer", consumed: false, ledger: 115 };

describe("x402/exact/stellar/precondition read by the transaction the caller names", () => {
  it("a payee-signed transaction under H is named as a foreign item, whether or not a transaction is named", async () => {
    const foreign = [expect.objectContaining({ transaction: hashOf(PAYEES), reason: "payee-signed" })];
    const unnamed = await read([PAYEES, OWN]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf(OWN), presented: "yes", foreign });
    const named = await read([PAYEES, OWN], hashOf(OWN));
    expect(named).toMatchObject({ state: "settled", transaction: hashOf(OWN), presented: "yes", foreign });
  });

  it.each([
    ["other-kind", { name: "kind", signer: "buyer", consumed: false, ledger: 115, otherKind: true }, undefined],
    ["other-account", { name: "account", signer: "buyer", consumed: false, ledger: 115, elsewhere: true }, undefined],
    ["given", GIVEN, [{ transaction: hashOf(GIVEN) }]],
  ] as const)("a payer's transaction under H for which %s holds is named, a transaction named", async (reason, t, others) => {
    const named = await read([t, OWN], hashOf(OWN), others);
    expect(named).toMatchObject({ state: "settled", transaction: hashOf(OWN), foreign: [expect.objectContaining({ transaction: hashOf(t), reason })] });
  });

  it("twin: a second act of the payer that meets every test of the act is named in no answer", async () => {
    // Unnamed, the read settles on the payment presented, though the other landed first (read-status rule 15).
    const unnamed = await read([FIRST, OWN]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf(OWN), presented: "yes", foreign: [] });
    // Named, it settles on the transaction the caller names, the payment presented or not.
    expect(await read([FIRST, OWN], hashOf(FIRST))).toMatchObject({ state: "settled", transaction: hashOf(FIRST), presented: "no", foreign: [] });
    const named = await read([FIRST, OWN], hashOf(OWN));
    expect(named).toMatchObject({ state: "settled", transaction: hashOf(OWN), presented: "yes", foreign: [] });
  });

  // The payer's act under H that consumed another of the buyer's entries, the named transaction not landed, is the act
  // asked about (read-status rules 7 and 15): settled on it, presented no, before and after the entry's expiration, never
  // pending beside it as a second act, and never failed.
  it("the named transaction not landed, the payer's act under another entry landed: settled on it, presented no", async () => {
    const unnamed = await read([FIRST]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf(FIRST) });
    const named = await read([FIRST], hashOf(OWN));
    expect(named).toMatchObject({ state: "settled", transaction: hashOf(FIRST), presented: "no", foreign: [] });
    const lapsed = await exactStellarPrecondition.status(
      { ...REF, payee: PAYEE.publicKey(), position: ISSUED, transaction: hashOf(OWN) } as never,
      readerOf([FIRST], { latest: REF.expiration + 1 }),
      { act: "payment", finality: "finalized" } as never,
    );
    expect(lapsed).toMatchObject({ state: "settled", transaction: hashOf(FIRST), presented: "no", foreign: [] });
  });

  it("a named transaction spelled in upper case makes the reference unparseable, with nothing read", async () => {
    let calls = 0;
    const r = readerOf([OWN]);
    const counted: StellarReader = {
      passphrase: async () => (calls++, r.passphrase()),
      latestLedger: async () => (calls++, r.latestLedger()),
      transaction: async (h) => (calls++, r.transaction(h)),
      ledgerHash: async (n) => (calls++, r.ledgerHash(n)),
      events: async (q) => (calls++, r.events(q)),
    };
    const answer = await exactStellarPrecondition.status(
      { ...REF, payee: PAYEE.publicKey(), position: ISSUED, transaction: hashOf(OWN).toUpperCase() } as never,
      counted,
      { act: "payment", finality: "finalized" } as never,
    );
    expect(answer).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(calls).toBe(0);
  });
});
