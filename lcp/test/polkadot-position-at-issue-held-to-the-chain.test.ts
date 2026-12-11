// The position at issue of a Polkadot read, held to the chain by the hash of the block at its height (the profile
// x402-exact-polkadot-lcp-assets-remark, rule 8, The search; read-status rules 4, 18 and 19). The vector file's rows
// hold the mismatch of a search; these hold what its rows cannot say: a lookup of the hint that fails at the same call,
// and a read of the position's hash that the endpoint does not hold, rejects or answers out of its form, each ending
// the read at the position the call began from, what a lookup found standing.
//
// The ledger is constructed (test/polkadot-ledger.ts): block 100 holds the presented extrinsic, landed and paid, the
// finalized height and the head 101, and the position at issue block 95.
import { describe, expect, it } from "vitest";
import { polkadotStatus, type PolkadotLanded, type PolkadotReader } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const T = `${blockHash(100n)}-0`;
const Q = { act: "payment", finality: "finalized" } as const;
const ledger = (landed: boolean): Ledger => ({
  blocks: new Map(landed ? [[100n, [{ raw: PRESENTED, events: [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()] }]]] : []),
  finalized: 101n,
  head: 101n,
  nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
});
const unreadable = (reason: string) => ({ state: "unreadable", reason, foreign: [] });
const HELD: PolkadotLanded = refOf(PRESENTED, 95n);
/** The position's hash with its last digit changed. */
const OTHER: PolkadotLanded = { ...HELD, position: { number: 95n, hash: `${blockHash(95n).slice(0, -1)}e` as `0x${string}` } };
/** The reader over a ledger whose endpoint answers the hash of block 95 as `hash` does. */
const answering = (landed: boolean, hash: () => Promise<`0x${string}` | null>): PolkadotReader => {
  const reader = readerOf(ledger(landed));
  return { ...reader, blockHash: async (n) => (n === 95n ? hash() : reader.blockHash(n)) };
};

describe("a Polkadot position at issue the endpoint's chain holds under another hash", () => {
  it("is position-mismatch where the read of the hint fails at the same call, the fault no call can pass", async () => {
    const failing = (): PolkadotReader => ({
      ...readerOf(ledger(false)),
      rawExtrinsics: async (b) => {
        if (b === blockHash(100n)) throw new Error("rate limited");
        return [];
      },
    });
    expect(await polkadotStatus({ ...OTHER, transaction: T }, failing(), Q)).toEqual(unreadable("position-mismatch"));
    // The position the chain holds: the lookup's own reason.
    expect(await polkadotStatus({ ...HELD, transaction: T }, failing(), Q)).toEqual(unreadable("transport"));
  });
});

describe("a read of the hash at the position at issue that fails", () => {
  it("ends the read where the call begins, by its reason, the act the hint names standing", async () => {
    const answers: [string, () => Promise<`0x${string}` | null>][] = [
      ["history-gap", async () => null],
      ["transport", async () => Promise.reject(new Error("rate limited"))],
      ["unparseable", async () => "0x5f"],
    ];
    for (const [reason, hash] of answers) {
      expect([reason, await polkadotStatus(HELD, answering(true, hash), Q)]).toEqual([reason, unreadable(reason)]);
      expect([reason, plain(await polkadotStatus({ ...HELD, transaction: T }, answering(true, hash), Q))]).toMatchObject([reason, { state: "settled", transaction: T, presented: "yes" }]);
    }
  });
});
