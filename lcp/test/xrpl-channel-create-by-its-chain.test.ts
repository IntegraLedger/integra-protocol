// x402/upto/xrpl's read of a channel the validated ledger shows, through a server whose `account_tx` covers the range
// asked and leaves the channel's create out, as an index with a hole answers it. `before-position` rested on that
// listing: a channel whose create the listing, read whole, did not hold was answered created at or before the
// position. The read now follows the channel's own thread instead: the `PayChannel` entry names the transaction that
// last modified it (`PreviousTxnID`, `PreviousTxnLgrSeq`), and each transaction's metadata names the one before it for
// that entry, back to the `PaymentChannelCreate` whose metadata creates it. Each step is a lookup by hash, which a
// server that does not hold the transaction answers as not found, never as another; and a step in a ledger before the
// one the agreement settled by shows the create before it (read-status rule 7). The ledger is constructed; the create is the vector file's (x402-upto-xrpl.json).
import { readFileSync } from "node:fs";
import { encode } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import type { XrplLanded, XrplReader, XrplStatus } from "../src/xrpl.js";
import { following, stating } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";

const U = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
const row = (U.status.rows as { channel: string; entry: { account: string; destination: string; amount: string }; opener: string }[])[0]!;
const CHANNEL = row.channel;
const CREATE_BLOB = U.status.blobs["create"] as string;
/** The ledger the agreement settled by, which the option states, and its position at issue, an earlier one. */
const AGREED = 950;
const ISSUED = 900;

/** A PaymentChannelClaim the payee signs against the channel: a transaction that modifies its entry. */
const claim = (n: number): string =>
  encode({
    TransactionType: "PaymentChannelClaim",
    Account: row.entry.destination,
    Channel: CHANNEL,
    Balance: String(1000 * n),
    Fee: "12",
    Flags: 0,
    Sequence: 40 + n,
    SigningPubKey: `ED${"33".repeat(32)}`,
    TxnSignature: "44".repeat(64),
  } as never);

/**
 * The channel's thread: the create at `createdAt`, then a claim at each ledger of `claims`, each claim's metadata naming
 * the transaction before it for the channel's entry. The server answers `tx` by hash for each, the entry with the last
 * one's `PreviousTxnID`, and an `account_tx` that holds none of them.
 */
function serverOf(createdAt: number, claims: readonly number[]): { reader: XrplReader; looked: string[]; listed: number[] } {
  const create: XrplLanded = landed(CREATE_BLOB, { ledgerIndex: createdAt, createdChannels: [CHANNEL] });
  const thread: XrplLanded[] = [create];
  claims.forEach((at, i) => {
    const before = thread[thread.length - 1]!;
    thread.push(
      landed(claim(i + 1), {
        ledgerIndex: at,
        modifiedChannels: [{ id: CHANNEL, previousTxn: before.hash, previousLedger: before.ledgerIndex! }],
      }),
    );
  });
  const last = thread[thread.length - 1]!;
  const looked: string[] = [];
  const listed: number[] = [];
  const reader = xrplReader({
    tx: async (h) => {
      looked.push(h);
      return thread.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true };
    },
    accountTx: async (_a, range) => {
      listed.push(range.min);
      return { transactions: [], min: range.min, max: range.max };
    },
    channel: async (id) =>
      id === CHANNEL ? { ...row.entry, previousTxn: last.hash, previousLedger: last.ledgerIndex! } : { notFound: true, ledgerIndex: 1000 },
  });
  return { reader, looked, listed };
}

/** The read under the option stating the ledger its agreement settled by, which the create must come after. */
async function read(reader: XrplReader): Promise<XrplStatus> {
  const option = following(stating(U.fixed.O, ISSUED), AGREED);
  const ref = await uptoXrpl.reference({ ...U.fixed.P, accepted: option, payload: { ...U.fixed.P.payload, channelId: CHANNEL } } as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  return uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" });
}

describe("x402/upto/xrpl: a channel the ledger shows, its create after the agreement, account_tx leaving the create out", () => {
  it("the create, the entry's last modifier: settled on it, found by its hash", async () => {
    const { reader, looked } = serverOf(990, []);
    const answer = await read(reader);
    expect(answer).toMatchObject({ state: "settled", transaction: txHash(CREATE_BLOB), position: 990, presented: "yes" });
    expect(looked).toContain(txHash(CREATE_BLOB));
  });

  it("two claims since the create: the thread followed back through both to the create, settled on it", async () => {
    const { reader, looked } = serverOf(990, [995, 998]);
    const answer = await read(reader);
    expect(answer).toMatchObject({ state: "settled", transaction: txHash(CREATE_BLOB), position: 990 });
    expect(looked.slice(-3)).toStrictEqual([txHash(claim(2)), txHash(claim(1)), txHash(CREATE_BLOB)]);
  });
});

describe("x402/upto/xrpl: a channel the ledger shows, its create before the agreement", () => {
  it("a claim after the agreement whose metadata names the create at 940: before-position, the create not read", async () => {
    const { reader, looked } = serverOf(940, [995]);
    const answer = await read(reader);
    expect(answer).toStrictEqual({ state: "failed", reason: "before-position", finality: "validated", through: 1000, foreign: [] });
    expect(looked).toStrictEqual([txHash(claim(1))]);
  });

  it("a claim in the ledger the agreement settled by, the entry's last modifier: looked up, its step at 940 before-position", async () => {
    const { reader, looked } = serverOf(940, [AGREED]);
    const answer = await read(reader);
    expect(answer).toStrictEqual({ state: "failed", reason: "before-position", finality: "validated", through: 1000, foreign: [] });
    expect(looked).toStrictEqual([txHash(claim(1))]);
  });

  it("the entry's last modifier before the agreement: before-position, nothing looked up", async () => {
    const { reader, looked, listed } = serverOf(940, [AGREED - 1]);
    const answer = await read(reader);
    expect(answer).toStrictEqual({ state: "failed", reason: "before-position", finality: "validated", through: 1000, foreign: [] });
    expect([looked, listed]).toStrictEqual([[], []]);
  });

  it("a step the server does not find, its history not shown: never failed", async () => {
    const { reader } = serverOf(940, [995]);
    const holed: XrplReader = { ...reader, tx: async () => ({ notFound: true, searchedAll: false }) };
    expect((await read(holed)).state).not.toBe("failed");
  });
});
