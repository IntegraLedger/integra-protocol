// The settler's XRPL reader (`xrplReader`, modules/xrpl/node.ts) against the XRPL Testnet answers lcp records in
// ../../lcp/test/fixtures/xrpl-delegated-batch-testnet.json (rippled 3.4.1, API version 2), replayed over HTTP. The
// recorded `account_tx` answer is replayed as recorded. The other forms are those same recorded transactions renamed
// into the members each answer names them by (xrpl.org's `tx` and `account_tx` pages; rippled 3.1.3, xrpld 3.3.0):
// `tx` answers `tx_blob` and `meta_blob` on API version 2 and `tx` and `meta` on version 1, `account_tx` answers
// `tx_blob` and `meta` on version 1. Version 1 is what the settler's calls get, since they name no `api_version`. The
// recording holds no `tx` answer for a landed transaction, so each `tx` answer here is renamed, not recorded. Every
// expected answer is a recorded value, or its hash as xrpl.js computes it.
import { readFileSync } from "node:fs";
import type { AtrHash } from "@integraledger/lcp";
import { exactXrpl } from "@integraledger/lcp/x402-exact-xrpl";
import { xrplStatus } from "@integraledger/lcp/xrpl";
import { decode, hashes } from "xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { xrplReader } from "../src/modules/xrpl/node.js";
import { stub, type Stub } from "./support.js";

interface Call {
  request: { method: string; params: [Record<string, unknown>] };
  answer: { result: Record<string, unknown> };
}
const F = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/xrpl-delegated-batch-testnet.json", import.meta.url), "utf8")) as {
  buyer: string;
  payee: string;
  delegate: string;
  delegated: string;
  reads: { name: string; blob: string; h: AtrHash; fromLedger: number }[];
  calls: Call[];
};
type Version = 1 | 2;

/** The recorded answer to a call, the call's members as the settler sends them (no `api_version`). */
function recorded(method: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
  const key = JSON.stringify({ method, params: [{ ...params, api_version: 2 }] });
  return F.calls.find((c) => JSON.stringify(c.request) === key)?.answer.result;
}

/** One transaction of an answer in the members `version` names it by, for `method`. */
function shaped(t: Record<string, unknown>, method: "tx" | "account_tx", version: Version): Record<string, unknown> {
  if (version === 2) return t;
  const { tx_blob, meta_blob, ...rest } = t;
  return method === "tx" ? { ...rest, tx: tx_blob, meta: meta_blob } : { ...rest, tx_blob, meta: meta_blob };
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** A server answering as the recording, in `version`'s members; a call the recording does not hold is refused. */
async function serverAs(version: Version, extra: (method: string, p: Record<string, unknown>) => Record<string, unknown> | undefined = () => undefined) {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    const p = params[0] ?? {};
    // Constructed: the recording holds no `ledger` call, so every ledger is answered under the hash the references state.
    const ledger: Record<string, unknown> | undefined = method === "ledger" ? { ledger_index: p["ledger_index"], ledger_hash: LEDGER_HASH, validated: true, status: "success" } : undefined;
    const r = extra(method, p) ?? ledger ?? recorded(method, p);
    if (r === undefined) return { result: { error: "unknownCmd", status: "error" } };
    if (method === "account_tx" && Array.isArray(r["transactions"])) {
      return { result: { ...r, transactions: (r["transactions"] as Record<string, unknown>[]).map((t) => shaped(t, "account_tx", version)) } };
    }
    return { result: r };
  });
  return xrplReader("xrpl:1", node.url, performance.now() + 10_000);
}

/** The recorded account_tx's transactions, as rippled answered them (API version 2). */
const LANDED = F.calls.find((c) => c.request.method === "account_tx")!.answer.result["transactions"] as Record<string, unknown>[];
const VALIDATED = (F.calls[0]!.answer.result["info"] as { validated_ledger: { seq: number } }).validated_ledger.seq;

// The issue ledger's hash, which no read holds to the chain yet: any in the XRP Ledger's spelling.
const LEDGER_HASH = "08EC35C2B63029E0BC3BF485EBE62D96D2DFDF3DE917EECAE95906E7F8DC3E97";

describe("the settler's XRPL reader takes a landed transaction in every form rippled answers it", () => {
  it.each([1, 2] as const)("`tx` on API version %i: the transaction, its result and its ledger", async (version) => {
    const t = LANDED[0]!;
    const hash = hashes.hashSignedTx(t["tx_blob"] as string);
    const reader = await serverAs(version, (m, p) => (m === "tx" && p["transaction"] === hash ? { ...shaped(t, "tx", version), hash, status: "success" } : undefined));
    expect(await reader.tx(hash, null)).toMatchObject({ hash, validated: true, ledgerIndex: t["ledger_index"], result: "tesSUCCESS", blob: t["tx_blob"] });
  });

  it.each([1, 2] as const)("`account_tx` on API version %i: every transaction of the page", async (version) => {
    const reader = await serverAs(version);
    const page = await reader.accountTx(F.buyer, { min: 22467728, max: VALIDATED });
    expect(page.transactions.map((t) => [t.hash, t.blob, t.result])).toEqual(
      LANDED.map((t) => [hashes.hashSignedTx(t["tx_blob"] as string), t["tx_blob"], expect.stringMatching(/^tes|^tec/)]),
    );
  });

  it("refuses an answer with no binary transaction or metadata, as `tx` answers without `binary`: JSON objects", async () => {
    const t = LANDED[0]!;
    const hash = hashes.hashSignedTx(t["tx_blob"] as string);
    const reader = await serverAs(1, (m) => (m === "tx" ? { tx: { TransactionType: "Payment" }, meta: { TransactionResult: "tesSUCCESS" }, hash, validated: true, status: "success" } : undefined));
    await expect(reader.tx(hash, null)).rejects.toThrow(/^malformed: tx: /);
  });
});

describe("the settler's XRPL reader names a validated ledger as the latest a search reads to", () => {
  it("refuses a `server_info` that names no validated ledger", async () => {
    const reader = await serverAs(2, (m) => (m === "server_info" ? { info: { complete_ledgers: "empty" }, status: "success" } : undefined));
    await expect(reader.server()).rejects.toThrow(/^malformed: server_info: /);
  });
});

/**
 * What a rippled server answers beyond the recording, as its source states it. Its open ledger lies past its validated
 * one: `ledger_current` answers the validated ledger plus one, the least it can be. `account_tx` reads validated ledgers
 * only: asked for a range ending past the validated ledger, on API version 1 it answers the range up to the validated
 * ledger and names that as its `ledger_index_max`, and on version 2 it refuses the request `lgrIdxMalformed` (rippled's
 * src/xrpld/rpc/handlers/account/AccountTx.cpp, its checks of `ledger_index_max` against the validated range).
 */
function pastValidated(version: Version) {
  return (method: string, p: Record<string, unknown>): Record<string, unknown> | undefined => {
    if (method === "ledger_current") return { ledger_current_index: VALIDATED + 1, status: "success" };
    if (method !== "account_tx" || typeof p["ledger_index_max"] !== "number" || p["ledger_index_max"] <= VALIDATED) return undefined;
    if (version === 2) return { error: "lgrIdxMalformed", status: "error" };
    return recorded("account_tx", { ...p, ledger_index_max: VALIDATED });
  };
}

// lcp's own reading of the recorded history, through the settler's reader on both versions: the payment's Sequence was
// taken by the buyer's delegated Payment, which a search to the validated ledger reads whole. `account_tx` is a listing,
// so the search proves absence only by the buyer's account before the search (the profile x402-exact-xrpl, rule 15),
// which the recording does not hold, the public testnet having since been reset: the recorded answers alone answer
// `absence-unproven`, and with the account answered as the first recorded transaction of the buyer's signed it, its
// Sequence and no ticket, at the ledger before the search, final failed. A search to the open ledger never reads
// whole, since `account_tx` never covers a ledger past the validated one.
describe("lcp's read through the settler's reader, over the recorded Testnet history", () => {
  const r = F.reads.find((x) => x.name === "delegated")!;
  /** The buyer's account at the ledger before the search, as the first recorded transaction of the buyer's signed it. */
  const before = (version: Version) => {
    const first = decode(LANDED[0]!["tx_blob"] as string) as { Sequence: number };
    const past = pastValidated(version);
    return (method: string, p: Record<string, unknown>): Record<string, unknown> | undefined =>
      method === "account_info" && p["ledger_index"] === r.fromLedger - 1
        ? { account_data: { Account: F.buyer, Sequence: first.Sequence }, ledger_index: r.fromLedger - 1, validated: true, status: "success" }
        : past(method, p);
  };
  it.each([1, 2] as const)("on API version %i, the recorded answers alone: absence-unproven, the account before the search unread", async (version) => {
    const accepted = { scheme: "exact", network: "xrpl:1", amount: String(decode(r.blob)["Amount"]), asset: "XRP", payTo: F.payee, maxTimeoutSeconds: 60, extra: { areFeesSponsored: false, invoiceId: `lcp:sha256:${r.h}` } };
    const signed = await exactXrpl.reference({ x402Version: 2, accepted, payload: { signedTxBlob: r.blob } } as never, accepted as never);
    if ("code" in signed) throw new Error(signed.code);
    const reader = await serverAs(version, pastValidated(version));
    expect(await xrplStatus({ ...signed, position: { number: r.fromLedger, hash: LEDGER_HASH } }, reader, { act: "payment", finality: "validated" })).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      foreign: [],
    });
  });
  it.each([1, 2] as const)("on API version %i, with the open ledger past the validated one: failed, instrument-consumed, at the validated mark", async (version) => {
    // The payment as the buyer presented it, its option's invoice the recorded H: lcp's reference names its instrument.
    const accepted = { scheme: "exact", network: "xrpl:1", amount: String(decode(r.blob)["Amount"]), asset: "XRP", payTo: F.payee, maxTimeoutSeconds: 60, extra: { areFeesSponsored: false, invoiceId: `lcp:sha256:${r.h}` } };
    const signed = await exactXrpl.reference({ x402Version: 2, accepted, payload: { signedTxBlob: r.blob } } as never, accepted as never);
    if ("code" in signed) throw new Error(signed.code);
    expect(signed.h).toBe(r.h);
    const ref = { ...signed, position: { number: r.fromLedger, hash: LEDGER_HASH } };
    const reader = await serverAs(version, before(version));
    expect(await xrplStatus(ref, reader, { act: "payment", finality: "validated" })).toMatchObject({
      state: "failed",
      reason: "instrument-consumed",
      finality: "validated",
      transaction: F.delegated,
      signer: F.delegate,
    });
  });
});

// `ledger` by index, by which lcp holds the position at issue to the ledger: the answers lcp records of the Testnet in
// ../../lcp/test/fixtures/xrpl-ledger-testnet.json, replayed over HTTP.
describe("the settler's XRPL reader: a ledger by its index", () => {
  const G = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/xrpl-ledger-testnet.json", import.meta.url), "utf8")) as { calls: Call[] };
  const replaying = (edit: (r: Record<string, unknown>) => Record<string, unknown> = (r) => r) =>
    serverAs(1, (method, p) => {
      const c = G.calls.find((x) => method === "ledger" && x.request.params[0]["ledger_index"] === p["ledger_index"]);
      return c === undefined ? undefined : edit(c.answer.result);
    });

  it("is its index and its ledger_hash, and not found where the server does not hold it", async () => {
    const reader = await replaying();
    expect(await reader.ledger(387000)).toEqual({ ledgerIndex: 387000, hash: "42B348D1B07549D0ACEC76347791EAF8B2D25916F49EB1A98DE95B2B83A26E63" });
    expect(await reader.ledger(999999999)).toEqual({ notFound: true });
  });

  it("is not found where the server has not validated it, and fails where the answer names no hash", async () => {
    expect(await (await replaying((r) => ({ ...r, validated: false }))).ledger(387000)).toEqual({ notFound: true });
    await node!.close();
    const reader = await replaying(({ ledger_hash: _, ...r }) => r);
    await expect(reader.ledger(387000)).rejects.toThrow();
  });
});
