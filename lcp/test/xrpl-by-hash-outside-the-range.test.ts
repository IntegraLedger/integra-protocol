// mpp/charge/xrpl's read of a payment presented by its hash alone, against rippled's answer to `tx` by hash over a range
// that does not hold the transaction: rippled 3.4.1 on XRPL mainnet answers the transaction, validated in its own
// ledger, whatever the range asked (recorded by the settler's test, fixtures/xrpl-mainnet-by-hash.json.gz, for ranges
// before and after the payment's ledger 108683536). The read took that answer as the payment found in the range, and
// settled on a transaction validated before the issue ledger, or past the validated ledger the read holds. A
// transaction is in one ledger only: an answer naming another ledger shows the range does not hold it.
import { encode } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import { xrplChargeStatus, type XrplReader } from "../src/xrpl.js";
import { issuedAt } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

/** A Payment carrying MPP's InvoiceID, constructed: H itself, 64 hex digits. */
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as const;
const PAYEE = "rpjfAeE3DeeHPFnN2PgGFW5YxnZFAjrEyN";
const BLOB = encode({
  TransactionType: "Payment",
  Account: "r3sNTMefq5gsRumMYsNznnX6yzzxVH6dTC",
  Destination: PAYEE,
  Amount: "1000000",
  InvoiceID: H.slice(2).toUpperCase(),
  Fee: "12",
  Flags: 0,
  Sequence: 7,
  LastLedgerSequence: 1000,
  SigningPubKey: `ED${"11".repeat(32)}`,
  TxnSignature: "22".repeat(64),
} as never);
const PAYMENT = landed(BLOB, { ledgerIndex: 950, delivered: "1000000" });

/** A server that answers `tx` by the payment's hash with the payment, over any range, as rippled does; and each range asked. */
function serverOf(validated: number): { reader: XrplReader; ranges: ({ min: number; max: number } | null)[] } {
  const ranges: ({ min: number; max: number } | null)[] = [];
  const reader = xrplReader({
    server: async () => ({ validated, completeLedgers: `1-${validated}` }),
    tx: async (h, range) => {
      ranges.push(range);
      return h === PAYMENT.hash ? PAYMENT : { notFound: true, searchedAll: true };
    },
  });
  return { reader, ranges };
}
/** The payment's reference, as `reference` gives it under an option stating `issued` as its position at issue. */
const ref = (issued: number) => ({ network: "xrpl:1" as const, transaction: PAYMENT.hash, h: H, payee: PAYEE, position: issuedAt(issued) });

describe("mpp/charge/xrpl: rippled answers the payment by its hash over a range that does not hold it", () => {
  it("control: the range holds the payment's ledger: settled on it", async () => {
    const { reader, ranges } = serverOf(1000);
    expect(await xrplChargeStatus(ref(900), reader, { act: "payment", finality: "validated" })).toMatchObject({ state: "settled", transaction: PAYMENT.hash });
    expect(ranges[0]).toStrictEqual({ min: 900, max: 1000 });
  });

  it("a payment validated before the issue ledger is not this sale's: pending, never settled", async () => {
    const { reader, ranges } = serverOf(1000);
    const answer = await xrplChargeStatus(ref(960), reader, { act: "payment", finality: "validated" });
    expect(answer).toStrictEqual({ state: "pending", reason: "not-found", search: { ledger: 1001, lookup: true }, rangeLeft: false, foreign: [] });
    expect(ranges).toStrictEqual([{ min: 960, max: 1000 }]);
  });

  it("a payment validated past the validated ledger the read holds: pending, never settled", async () => {
    const { reader, ranges } = serverOf(940);
    const answer = await xrplChargeStatus(ref(900), reader, { act: "payment", finality: "validated" });
    expect(answer).toStrictEqual({ state: "pending", reason: "not-found", search: { ledger: 941, lookup: true }, rangeLeft: false, foreign: [] });
    expect(ranges).toStrictEqual([{ min: 900, max: 940 }]);
  });
});
