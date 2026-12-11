// The read of an XRPL channel at coverage `none` (`xrplChannelStatus`, through x402/upto/xrpl's status) when the
// channel's create validates between the read's `server_info` and its `ledger_entry`. The entry then shows the channel
// at a validated ledger later than the one `server_info` stated, which put the create past a search of `account_tx` that
// ended at the validated ledger first stated, and answered a final `failed`, `before-position`, for a channel the seller
// is then paid from. The read of a channel the ledger shows no longer searches: the entry names the transaction that
// last modified it (`PreviousTxnID`, `PreviousTxnLgrSeq`), from which the read follows the channel's thread back to its
// create, each step a lookup by hash, so no ledger `server_info` states bounds it. Its twin: a channel created in a ledger
// before the one its agreement settled by still answers `failed`, `before-position`, on the same advancing server, from
// the entry alone.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/index.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import type { PaymentRequirements } from "../src/x402.js";
import type { XrplLanded } from "../src/xrpl.js";
import { following, stating } from "./fixtures/xrpl-position.js";
import { xrplReader } from "./fixtures/xrpl-reader.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
/** The option, stating ledger 950 as its position at issue and as the one its agreement settled by, and the payment that answers it. */
const O = following(stating(V.fixed.O as PaymentRequirements, 950), 950);
const P: Record<string, unknown> = { ...V.fixed.P, accepted: O };
/** The vector's first status row: the payer's create, the channel shown. */
const ROW = V.status.rows[0] as { channel: string; entry: Record<string, string>; opener: string };
const BLOB = V.status.blobs.create as string;
const HASH = createHash("sha512").update(Buffer.from(`54584E00${BLOB}`, "hex")).digest().subarray(0, 32).toString("hex").toUpperCase();

/**
 * A server at validated ledger 1000, on which the create validates in `createdAt` the moment the read asks for the
 * channel's entry, which names the create as its last modifier: every `server_info` after that call states ledger 1001.
 */
function racing(createdAt: number) {
  let validated = 1000;
  const sent: string[] = [];
  const create: XrplLanded = { hash: HASH, validated: true, ledgerIndex: createdAt, result: "tesSUCCESS", blob: BLOB, createdChannels: [ROW.channel] };
  const reader = xrplReader({
    server: async () => {
      sent.push(`server_info@${validated}`);
      return { validated, completeLedgers: `1-${validated}` };
    },
    channel: async (id) => {
      validated = 1001;
      sent.push("ledger_entry");
      return id === ROW.channel ? ({ ...ROW.entry, previousTxn: HASH, previousLedger: createdAt } as never) : { notFound: true, ledgerIndex: validated };
    },
    tx: async (h) => {
      sent.push(`tx ${h}`);
      return h === HASH ? create : { notFound: true, searchedAll: true };
    },
    accountTx: async (a, range) => {
      sent.push(`account_tx ${range.min}-${range.max}`);
      const inRange = a === ROW.opener && createdAt >= range.min && createdAt <= range.max && createdAt <= validated;
      return { transactions: inRange ? [create] : [], min: range.min, max: range.max };
    },
  });
  return { reader, sent };
}

async function read(createdAt: number) {
  const presented = { ...P, payload: { ...(P["payload"] as object), channelId: ROW.channel } };
  const ref = await uptoXrpl.reference(presented as never, O);
  if (isRefusal(ref)) throw new Error(ref.code);
  const { reader, sent } = racing(createdAt);
  const answer = await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" });
  return { answer, sent };
}

describe("x402/upto/xrpl read: a channel created between server_info and ledger_entry", () => {
  it("follows the entry to its create and settles on it, whatever server_info stated, never a final failed", async () => {
    const { answer, sent } = await read(1001);
    expect(answer).toMatchObject({ state: "settled", transaction: HASH, position: 1001, finality: "validated", presented: "yes" });
    expect(sent).toStrictEqual(["server_info@1000", "ledger_entry", `tx ${HASH}`]);
  });

  it("twin: a channel created before the ledger its agreement settled by is failed, before-position, from the entry alone", async () => {
    const { answer, sent } = await read(949);
    expect(answer).toStrictEqual({ state: "failed", reason: "before-position", finality: "validated", through: 1000, foreign: [] });
    expect(sent).toStrictEqual(["server_info@1000", "ledger_entry"]);
  });

  // An `account_tx` that answers as rippled's API version 1 does past the validated ledger: the range up to the
  // validated ledger, named as its `ledger_index_max` (rippled's src/xrpld/rpc/handlers/account/AccountTx.cpp). The
  // channel the validated ledger does not show: the payer's search reads to the validated ledger and holds no create.
  it("searches to the validated ledger for a channel the ledger does not show", async () => {
    const presented = { ...P, payload: { ...(P["payload"] as object), channelId: ROW.channel } };
    const ref = await uptoXrpl.reference(presented as never, O);
    if (isRefusal(ref)) throw new Error(ref.code);
    const ranges: string[] = [];
    const reader = xrplReader({
      server: async () => ({ validated: 1000, completeLedgers: "1-1000" }),
      channel: async () => ({ notFound: true, ledgerIndex: 1000 }),
      accountTx: async (_a, range) => {
        ranges.push(`${range.min}-${range.max}`);
        return { transactions: [], min: range.min, max: Math.min(range.max, 1000) };
      },
    });
    const answer = await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" });
    expect(answer).toStrictEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
    // From the issue ledger, that ledger included.
    expect(ranges).toStrictEqual(["950-1000"]);
  });

  // A create a reader answers with `validated` false, in the ledgers asked, is read at `current`, no mark: `pending`,
  // `below-mark`, never settled (profile x402-upto-xrpl, rule 11). The channel the validated ledger does not show.
  it("a create answered with validated false is pending, below-mark, read at current", async () => {
    const presented = { ...P, payload: { ...(P["payload"] as object), channelId: ROW.channel } };
    const ref = await uptoXrpl.reference(presented as never, O);
    if (isRefusal(ref)) throw new Error(ref.code);
    const create: XrplLanded = { hash: HASH, validated: false, ledgerIndex: 1000, result: "tesSUCCESS", blob: BLOB, createdChannels: [ROW.channel] };
    const reader = xrplReader({
      channel: async () => ({ notFound: true, ledgerIndex: 1000 }),
      accountTx: async (a, range) => ({ transactions: a === ROW.opener ? [create] : [], min: range.min, max: range.max }),
    });
    const answer = await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" });
    expect(answer).toMatchObject({ state: "pending", reason: "below-mark", transaction: HASH, position: 1000, finality: "current" });
  });
});
