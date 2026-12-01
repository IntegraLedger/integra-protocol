// The settler's XRPL reader (`xrplReader`, modules/xrpl/node.ts) and lcp's read of a payment presented by its hash,
// against XRPL mainnet answers a public rippled (xrplcluster.com, rippled 3.4.1) gave to the calls the read makes,
// replayed over HTTP (fixtures/xrpl-mainnet-by-hash.json.gz). A call the recording does not hold is refused as rippled
// refuses an unknown command. The recording holds the two answers the defects turn on: rippled refuses `tx` over a
// ledger range wider than 1,000 ledgers (`excessiveLgrRange`), and a binary answer's metadata carries no
// `delivered_amount`, which rippled adds only to a JSON answer. Every expected value is the same server's JSON answer for
// the same transaction (`binary: false`), recorded beside it.
import type { AtrHash } from "@integraledger/lcp";
import { xrplChargeStatus, xrplStatus, type XrplReader } from "@integraledger/lcp/xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { xrplReader } from "../src/modules/xrpl/node.js";
import { fixture, stub, type Stub } from "./support.js";

interface Call {
  request: { method: string; params: [Record<string, unknown>] };
  answer: { result: Record<string, unknown> };
}
const F = fixture("xrpl-mainnet-by-hash.json.gz") as {
  payments: { hash: string; ledger: number; fromLedger: number; account: string; destination: string; invoice: string | null }[];
  calls: Call[];
};
const INFO = F.calls.find((c) => c.request.method === "server_info")!.answer.result;
const VALIDATED = (INFO["info"] as { validated_ledger: { seq: number } }).validated_ledger.seq;
const INVOICE = F.payments[1]!;
const INVOICE_ACCOUNT = INVOICE.account;
const NEVER = "AB".repeat(32);

/**
 * The recorded answer to a call with exactly these members, or none. The payer's `account_tx` was recorded once, from the
 * issue ledger to the validated ledger in one page; a narrower range is answered by that page's transactions within it,
 * as rippled lists them.
 */
function recorded(method: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
  if (method === "account_tx" && params["account"] === INVOICE_ACCOUNT && params["marker"] === undefined) {
    const page = F.calls.find((c) => c.request.method === "account_tx" && c.request.params[0]["account"] === INVOICE_ACCOUNT)!.answer.result;
    const min = page["ledger_index_min"] as number;
    const max = page["ledger_index_max"] as number;
    const lo = params["ledger_index_min"] as number;
    const hi = params["ledger_index_max"] as number;
    if (lo < min || hi > max) return undefined;
    const transactions = (page["transactions"] as { ledger_index: number }[]).filter((t) => t.ledger_index >= lo && t.ledger_index <= hi);
    return { ...page, ledger_index_min: lo, ledger_index_max: hi, transactions };
  }
  const key = JSON.stringify({ method, params });
  return F.calls.find((c) => JSON.stringify({ method: c.request.method, params: c.request.params[0] }) === key)?.answer.result;
}

let node: Stub | undefined;
const sent: { method: string; params: Record<string, unknown> }[] = [];
afterEach(async () => {
  await node?.close();
  node = undefined;
  sent.length = 0;
});

/** A server answering as the recording, `edit` changing an answer first; a call the recording does not hold is refused. */
async function server(edit: (method: string, p: Record<string, unknown>, r: Record<string, unknown> | undefined) => Record<string, unknown> | undefined = (_m, _p, r) => r): Promise<XrplReader> {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    const p = params[0] ?? {};
    sent.push({ method, params: p });
    const r = edit(method, p, recorded(method, p));
    return { result: r ?? { error: "unknownCmd", status: "error" } };
  });
  return xrplReader("xrpl:0", node.url, performance.now() + 10_000);
}

const tooWide = () => sent.filter((c) => c.method === "tx" && typeof c.params["min_ledger"] === "number" && (c.params["max_ledger"] as number) - (c.params["min_ledger"] as number) > 1000);

describe("a payment presented by its hash, read more than 1,000 ledgers after its issue ledger", () => {
  it("the recording: rippled refuses `tx` over 1,001 ledgers and answers it over 1,000", () => {
    expect(recorded("tx", { transaction: INVOICE.hash, binary: true, min_ledger: INVOICE.fromLedger, max_ledger: VALIDATED })!["error"]).toBe("excessiveLgrRange");
    expect(recorded("tx", { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1001, max_ledger: VALIDATED })!["error"]).toBe("excessiveLgrRange");
    expect(recorded("tx", { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1000, max_ledger: VALIDATED })).toMatchObject({ error: "txnNotFound", searched_all: true });
    expect(VALIDATED - INVOICE.fromLedger).toBeGreaterThan(1000);
  });

  it("settles a real MPP charge on the transaction that carries H, with no ranged `tx` rippled refuses", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: INVOICE.hash, h: `0x${INVOICE.invoice!.toLowerCase()}` as AtrHash, payee: INVOICE.destination, fromLedger: INVOICE.fromLedger };
    const s = await xrplChargeStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(s).toMatchObject({ state: "settled", transaction: INVOICE.hash, position: INVOICE.ledger, presented: "yes" });
    expect(tooWide()).toEqual([]);
  });

  it("an unknown hash read from 1,001 ledgers back is pending, never a final answer: a `tx` with no range searched no range whole", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: NEVER, h: `0x${"44".repeat(32)}` as AtrHash, payee: INVOICE.destination, fromLedger: VALIDATED - 1001 };
    const s = await xrplStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
    expect(tooWide()).toEqual([]);
  });

  it("an unknown hash read from 1,000 ledgers back keeps the ranged ask, which rippled answers searched whole", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: NEVER, h: `0x${"44".repeat(32)}` as AtrHash, payee: INVOICE.destination, fromLedger: VALIDATED - 1000 };
    await xrplStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(sent.filter((c) => c.method === "tx")).toEqual([{ method: "tx", params: { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1000, max_ledger: VALIDATED } }]);
  });
});

describe("a stale node at the by-hash ask: the transaction counts only on the positive facts of its own answer", () => {
  const ref = (fromLedger: number) => ({ network: "xrpl:0", transaction: INVOICE.hash, h: `0x${INVOICE.invoice!.toLowerCase()}` as AtrHash, payee: INVOICE.destination, fromLedger });

  it("a server_info one ledger behind the payment's ledger: the transaction is past the validated ledger the read holds, so pending", async () => {
    const behind = INVOICE.ledger - 1;
    const reader = await server((m, _p, r) => {
      if (m !== "server_info" || r === undefined) return r;
      const info = r["info"] as Record<string, unknown>;
      return { ...r, info: { ...info, validated_ledger: { ...(info["validated_ledger"] as object), seq: behind }, complete_ledgers: `32570-${behind}` } };
    });
    const s = await xrplChargeStatus(ref(behind - 1500) as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
    expect(tooWide()).toEqual([]);
  });

  it("a node that answers the transaction not validated: pending, never settled", async () => {
    // The node has not validated the payment's ledger: `tx` answers it unvalidated, and `account_tx`, which lists
    // validated ledgers only, does not list it.
    const reader = await server((m, p, r) => {
      if (m === "tx" && p["min_ledger"] === undefined && r !== undefined && r["error"] === undefined) return { ...r, validated: false };
      if (m === "account_tx" && r !== undefined) return { ...r, transactions: (r["transactions"] as { ledger_index: number }[]).filter((t) => t.ledger_index > INVOICE.ledger) };
      return r;
    });
    const s = await xrplChargeStatus(ref(INVOICE.fromLedger) as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
  });

  it("a transaction in a ledger before the issue ledger is not this sale's: pending, never settled", async () => {
    const reader = await server();
    const s = await xrplChargeStatus(ref(INVOICE.ledger + 1) as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
    expect(tooWide()).toEqual([]);
  });

  it("a node that dropped the history answers `txnNotFound` with no range: pending, never failed", async () => {
    const reader = await server((m, p, r) => {
      if (m === "server_info" && r !== undefined) return { ...r, info: { ...(r["info"] as object), complete_ledgers: `${VALIDATED - 100}-${VALIDATED}` } };
      if (m === "tx" && p["transaction"] === INVOICE.hash) return recorded("tx", { transaction: NEVER, binary: true });
      return r;
    });
    const s = await xrplChargeStatus(ref(INVOICE.fromLedger) as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
  });
});
