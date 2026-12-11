// An XRPL read whose position at issue is above the latest validated ledger the server serves: a server behind the one
// the seller read the issue ledger from. The search's range starts
// above the server's head, so its search was read whole without reading a ledger, and the read answered from it: a
// payment presented by its hash alone `pending`, `not-found`, and a channel the validated ledger does not show `pending`,
// `not-found`, each an absence stated over a range the server never reached. It is a range not reached, not history
// the server lacks: `pending`, `search-incomplete`, with range left (read-status rules 18 and 19). A channel the ledger
// shows needs no search, and its create stands whatever the position at issue, which places nothing (rule 7).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/index.js";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import type { PaymentRequirements } from "../src/x402.js";
import { xrplChargeStatus } from "../src/xrpl.js";
import { following, issuedAt, stating, unchecked } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
const O = V.fixed.O as PaymentRequirements;
const P = V.fixed.P as Record<string, unknown>;
const CHANNEL = (V.status.rows[0] as { channel: string }).channel;

/** The fixture's server, at validated ledger 1000, which reads nothing it has not validated. */
const VALIDATED = 1000;
const above = { state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] };

describe("an XRPL read whose position at issue is above the validated ledger the server serves", () => {
  it("mpp/charge/xrpl, a payment presented by its hash alone issued at ledger 1001: pending, with range left, never not-found", async () => {
    const asked: string[] = [];
    const reader = xrplReader({
      tx: async (h, range) => {
        asked.push(range === null ? `tx ${h}` : `tx ${h} ${range.min}-${range.max}`);
        return { notFound: true, searchedAll: range !== null };
      },
    });
    const ref = {
      network: "xrpl:1" as const,
      transaction: "AB".repeat(32),
      h: "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as const,
      payee: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY",
      position: issuedAt(VALIDATED + 1),
    };
    expect(await xrplChargeStatus(ref, reader, { act: "payment", finality: "validated" })).toStrictEqual(above);
    // The presented transaction is looked up by its hash, a way to look and no part of the search.
    expect(asked).toStrictEqual([`tx ${"AB".repeat(32)}`]);
  });

  it("x402/upto/xrpl, a channel the validated ledger does not show: pending, with range left, never not-found, and no search", async () => {
    const option = stating(O, VALIDATED + 1);
    const presented = { ...P, accepted: option, payload: { ...(P["payload"] as object), channelId: CHANNEL } };
    const ref = await uptoXrpl.reference(presented as never, option);
    if (isRefusal(ref)) throw new Error(ref.code);
    const sent: string[] = [];
    const reader = xrplReader({
      channel: async () => {
        sent.push("ledger_entry");
        return { notFound: true, ledgerIndex: VALIDATED };
      },
      accountTx: async (_a, range) => {
        sent.push(`account_tx ${range.min}-${range.max}`);
        return { transactions: [], min: range.min, max: range.max };
      },
    });
    expect(await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" })).toStrictEqual(above);
    expect(sent).toStrictEqual(["ledger_entry"]);
  });

  it("x402/upto/xrpl, a channel the validated ledger shows: its create, after the agreement the option states, is settled", async () => {
    const option = following(stating(O, VALIDATED + 1), 950);
    const ref = await uptoXrpl.reference({ ...P, accepted: option } as never, option);
    if (isRefusal(ref)) throw new Error(ref.code);
    const create = landed(V.create.blob, { createdChannels: [V.create.channel] });
    const entry = V.status.rows[0].entry;
    const reader = xrplReader({ channel: async () => entry, tx: async (h) => (h === create.hash ? create : { notFound: true, searchedAll: true }) });
    expect(await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated" })).toMatchObject({ state: "settled", transaction: create.hash, position: 990 });
  });
});

// The read took its start and its bound from what its caller gave, the reference's `fromLedger` and the query's `after`,
// apart from the option the payment answers. It takes both from the position at issue the reference states, which
// `reference` takes from the option as the seller issued it (read-status rule 4), and from nothing its caller writes: a
// caller written for the read that took them, adding `fromLedger` and writing `after` above the head, changes nothing.
describe("an XRPL read whose caller writes a position of its own", () => {
  it("mpp/charge/xrpl by its hash alone: the read searches from the issue ledger the reference states, never from the query's after", async () => {
    const asked: string[] = [];
    const reader = xrplReader({
      tx: async (h, range) => {
        asked.push(range === null ? `tx ${h}` : `tx ${h} ${range.min}-${range.max}`);
        return { notFound: true, searchedAll: range !== null };
      },
    });
    const ref = {
      network: "xrpl:1" as const,
      transaction: "AB".repeat(32),
      h: "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as const,
      payee: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY",
      position: issuedAt(900),
      fromLedger: 900,
    };
    const answer = await xrplChargeStatus(ref, reader, { act: "payment", finality: "validated", after: VALIDATED + 5 } as never);
    expect(unchecked(answer)).toStrictEqual({ state: "pending", reason: "not-found", search: { ledger: VALIDATED + 1, lookup: true }, rangeLeft: false, foreign: [] });
    expect(asked).toStrictEqual([`tx ${"AB".repeat(32)} 900-${VALIDATED}`]);
  });

  it("x402/upto/xrpl: the channel's read searches from the ledger the option states, never from the query's after", async () => {
    const option = stating(O, 950);
    const presented = { ...P, accepted: option, payload: { ...(P["payload"] as object), channelId: CHANNEL } };
    const ref = await uptoXrpl.reference(presented as never, option);
    if (isRefusal(ref)) throw new Error(ref.code);
    const sent: string[] = [];
    const reader = xrplReader({
      channel: async () => {
        sent.push("ledger_entry");
        return { notFound: true, ledgerIndex: VALIDATED };
      },
      accountTx: async (_a, range) => {
        sent.push(`account_tx ${range.min}-${range.max}`);
        return { transactions: [], min: range.min, max: range.max };
      },
    });
    const answer = await uptoXrpl.status({ ...ref, fromLedger: 950 } as never, reader, { act: "payment", finality: "validated", after: VALIDATED + 5 } as never);
    expect(unchecked(answer)).toStrictEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
    expect(sent).toStrictEqual(["ledger_entry", `account_tx 950-${VALIDATED}`]);
  });
});
