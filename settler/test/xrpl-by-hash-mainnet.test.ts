// The settler's XRPL reader (`xrplReader`, modules/xrpl/node.ts) and lcp's read of a payment presented by its hash,
// against XRPL mainnet answers a public rippled (xrplcluster.com, rippled 3.4.1) gave to the calls the read makes,
// replayed over HTTP (fixtures/xrpl-mainnet-by-hash.json.gz). A call the recording does not hold is refused as rippled
// refuses an unknown command. The recording holds the two answers the defects turn on: rippled refuses `tx` over a
// ledger range wider than 1,000 ledgers (`excessiveLgrRange`), and a binary answer's metadata carries no
// `delivered_amount`, which rippled adds only to a JSON answer. It holds too, recorded later from the same server,
// read-only, each ranged `tx` the lookup by hash makes, at most 1,000 ledgers past its first, and the payer's
// `account_tx` to the ledger its `account_info` answered: rippled answers a transaction by its hash whatever range is
// asked, its ledger outside the range where the range does not hold it. Every expected value is the same server's JSON
// answer for the same transaction (`binary: false`), recorded beside it.
import { readFileSync } from "node:fs";
import type { AtrHash } from "@integraledger/lcp";
import { xrplChargeStatus, xrplStatus, type XrplReader } from "@integraledger/lcp/xrpl";
import { decode, encode } from "xrpl";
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
const [XRP, INVOICE] = F.payments as [(typeof F.payments)[number], (typeof F.payments)[number]];
const INVOICE_ACCOUNT = INVOICE.account;
const PARTIAL = "6002C4D4E166669C9C759DC0A85B0433BC111A6B54FCC2CD17905CF68B6E558C";
/**
 * The position at issue a reference states, as lcp's `reference` takes it from the option: the issue ledger the read
 * searches from, that ledger included, the recording's `fromLedger` for a recorded payment, and that ledger's
 * `ledger_hash`, as the mainnet answers it (fixtures/xrpl-mainnet-ledgers.json), which the read holds to the ledger.
 */
const issuedAt = (ledger: number) => ({ number: ledger, hash: LEDGERS.get(ledger)! });
const NEVER = "AB".repeat(32);
/** The mainnet's hash of each ledger a reference states. */
const LEDGERS = new Map(
  (JSON.parse(readFileSync(new URL("./fixtures/xrpl-mainnet-ledgers.json", import.meta.url), "utf8")) as { calls: Call[] }).calls.map((c) => [
    c.answer.result["ledger_index"] as number,
    c.answer.result["ledger_hash"] as string,
  ]),
);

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
  if (method === "ledger") {
    const hash = LEDGERS.get(params["ledger_index"] as number);
    return hash === undefined ? undefined : { ledger_index: params["ledger_index"], ledger_hash: hash, validated: true, status: "success" };
  }
  const key = JSON.stringify({ method, params });
  return F.calls.find((c) => JSON.stringify({ method: c.request.method, params: c.request.params[0] }) === key)?.answer.result;
}
/** The chain's own JSON answer for a transaction. */
const json = (hash: string) => recorded("tx", { transaction: hash, binary: false })!;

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
const moved = (hash: string) => {
  const j = json(hash);
  const d = (j["meta"] as { delivered_amount: string | { currency: string; issuer: string; value: string } }).delivered_amount;
  return typeof d === "string" ? { asset: "XRP", amount: d } : { asset: `${d.currency}:${d.issuer}`, amount: d.value };
};

describe("a payment presented by its hash, read more than 1,000 ledgers after its issue ledger", () => {
  it("the recording: rippled answers the transaction by its hash over a range that does not hold its ledger", () => {
    for (const [min, max] of [[INVOICE.ledger + 1, INVOICE.ledger + 1001], [INVOICE.ledger - 1501, INVOICE.ledger - 501]] as const) {
      expect(recorded("tx", { transaction: INVOICE.hash, binary: true, min_ledger: min, max_ledger: max })).toMatchObject({ ledger_index: INVOICE.ledger, validated: true });
    }
  });

  it("the recording: rippled refuses `tx` over 1,001 ledgers and answers it over 1,000", () => {
    expect(recorded("tx", { transaction: INVOICE.hash, binary: true, min_ledger: INVOICE.fromLedger, max_ledger: VALIDATED })!["error"]).toBe("excessiveLgrRange");
    expect(recorded("tx", { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1001, max_ledger: VALIDATED })!["error"]).toBe("excessiveLgrRange");
    expect(recorded("tx", { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1000, max_ledger: VALIDATED })).toMatchObject({ error: "txnNotFound", searched_all: true });
    expect(VALIDATED - INVOICE.fromLedger).toBeGreaterThan(1000);
  });

  it("settles a real MPP charge on the transaction that carries H, what it delivered named, with no ranged `tx` rippled refuses", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: INVOICE.hash, h: `0x${INVOICE.invoice!.toLowerCase()}` as AtrHash, payee: INVOICE.destination, position: issuedAt(INVOICE.fromLedger) };
    const s = await xrplChargeStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(s).toMatchObject({ state: "settled", transaction: INVOICE.hash, position: INVOICE.ledger, presented: "yes" });
    expect((s as { moved?: unknown }).moved).toEqual([{ ...moved(INVOICE.hash), to: INVOICE.destination, transaction: INVOICE.hash }]);
    expect(tooWide()).toEqual([]);
  });

  it("an unknown hash read from 1,001 ledgers back is pending, never a final answer: a `tx` with no range searched no range whole", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: NEVER, h: `0x${"44".repeat(32)}` as AtrHash, payee: INVOICE.destination, position: issuedAt(VALIDATED - 1001) };
    const s = await xrplStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
    expect(tooWide()).toEqual([]);
  });

  it("an unknown hash read from 1,000 ledgers back keeps the ranged ask, which rippled answers searched whole", async () => {
    const reader = await server();
    const ref = { network: "xrpl:0", transaction: NEVER, h: `0x${"44".repeat(32)}` as AtrHash, payee: INVOICE.destination, position: issuedAt(VALIDATED - 1000) };
    await xrplStatus(ref as never, reader, { act: "payment", finality: "validated" });
    expect(sent.filter((c) => c.method === "tx")).toEqual([{ method: "tx", params: { transaction: NEVER, binary: true, min_ledger: VALIDATED - 1000, max_ledger: VALIDATED } }]);
  });
});

describe("a stale node at the by-hash ask: the transaction counts only on the positive facts of its own answer", () => {
  const ref = (issued: number) => ({ network: "xrpl:0", transaction: INVOICE.hash, h: `0x${INVOICE.invoice!.toLowerCase()}` as AtrHash, payee: INVOICE.destination, position: issuedAt(issued) });

  it("a server_info one ledger behind the payment's ledger: the server answers the transaction validated, so settled on it", async () => {
    const behind = INVOICE.ledger - 1;
    const reader = await server((m, _p, r) => {
      if (m !== "server_info" || r === undefined) return r;
      const info = r["info"] as Record<string, unknown>;
      return { ...r, info: { ...info, validated_ledger: { ...(info["validated_ledger"] as object), seq: behind }, complete_ledgers: `32570-${behind}` } };
    });
    const s = await xrplChargeStatus(ref(behind - 1500) as never, reader, { act: "payment", finality: "validated" });
    expect(s).toMatchObject({ state: "settled", transaction: INVOICE.hash, position: INVOICE.ledger });
    expect(tooWide()).toEqual([]);
  });

  it("a node that answers the transaction not validated: pending, never settled", async () => {
    // The node has not validated the payment's ledger: `tx` answers it unvalidated, and `account_tx`, which lists
    // validated ledgers only, does not list it.
    const reader = await server((m, p, r) => {
      if (m === "tx" && p["transaction"] === INVOICE.hash && r !== undefined && r["error"] === undefined) return { ...r, validated: false };
      if (m === "account_tx" && r !== undefined) return { ...r, transactions: (r["transactions"] as { ledger_index: number }[]).filter((t) => t.ledger_index > INVOICE.ledger) };
      return r;
    });
    const s = await xrplChargeStatus(ref(INVOICE.fromLedger) as never, reader, { act: "payment", finality: "validated" });
    expect(s.state).toBe("pending");
  });

  it("a transaction carrying H in a ledger before the issue ledger is the act, wherever it lies: settled", async () => {
    const reader = await server();
    const s = await xrplChargeStatus(ref(INVOICE.ledger + 1) as never, reader, { act: "payment", finality: "validated" });
    expect(s).toMatchObject({ state: "settled", transaction: INVOICE.hash, position: INVOICE.ledger });
    expect(tooWide()).toEqual([]);
  });

  it("a node that dropped the history answers `txnNotFound` with no range: unreadable, history-gap, never failed", async () => {
    // Its complete_ledgers holds none of the range the lookup asks, which it does not search whole: at the position the
    // call began from, a fault no call can pass, the history the payment would be in not shown (read-status rule 19).
    const reader = await server((m, p, r) => {
      if (m === "server_info" && r !== undefined) return { ...r, info: { ...(r["info"] as object), complete_ledgers: `${VALIDATED - 100}-${VALIDATED}` } };
      if (m === "tx" && p["transaction"] === INVOICE.hash) return recorded("tx", { transaction: NEVER, binary: true });
      return r;
    });
    const s = await xrplChargeStatus(ref(INVOICE.fromLedger) as never, reader, { act: "payment", finality: "validated" });
    expect(s).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});

describe("what a payment delivered, from its binary metadata", () => {
  it("the recording: a binary answer's metadata carries no `delivered_amount`, and a non-partial payment none of `DeliveredAmount`", () => {
    const meta = decode(recorded("tx", { transaction: XRP.hash, binary: true })!["meta"] as string);
    expect(meta["delivered_amount"]).toBeUndefined();
    expect(meta["DeliveredAmount"]).toBeUndefined();
  });

  it.each([
    ["an XRP payment", XRP.hash],
    ["an issued-currency payment", INVOICE.hash],
  ])("%s that is not partial delivered its Amount, as the chain's JSON answer states", async (_n, hash) => {
    const reader = await server();
    const l = await reader.tx(hash, null);
    const d = (json(hash)["meta"] as { delivered_amount: unknown }).delivered_amount;
    expect(l).toMatchObject({ validated: true, result: "tesSUCCESS", delivered: d });
  });

  it("a partial payment delivered its `DeliveredAmount`, not its Amount", async () => {
    const reader = await server();
    const l = await reader.tx(PARTIAL, null);
    const j = json(PARTIAL);
    expect((j["Flags"] as number) & 0x00020000).not.toBe(0);
    expect(l).toMatchObject({ delivered: (j["meta"] as { delivered_amount: unknown }).delivered_amount });
    expect((l as { delivered?: unknown }).delivered).not.toEqual(j["Amount"]);
  });

  it("a partial payment whose metadata names no `DeliveredAmount` names nothing delivered, never its Amount", async () => {
    const binary = recorded("tx", { transaction: PARTIAL, binary: true })!;
    const meta = decode(binary["meta"] as string) as Record<string, unknown>;
    delete meta["DeliveredAmount"];
    const reader = await server((m, p, r) => (m === "tx" && p["transaction"] === PARTIAL && p["binary"] === true ? { ...r, meta: encode(meta as never) } : r));
    const l = await reader.tx(PARTIAL, null);
    expect(l).toMatchObject({ result: "tesSUCCESS" });
    expect((l as { delivered?: unknown }).delivered).toBeUndefined();
  });

  it("a failed payment names nothing delivered", async () => {
    const binary = recorded("tx", { transaction: XRP.hash, binary: true })!;
    const meta = decode(binary["meta"] as string) as Record<string, unknown>;
    const reader = await server((m, p, r) => (m === "tx" && p["transaction"] === XRP.hash && p["binary"] === true ? { ...r, meta: encode({ ...meta, TransactionResult: "tecPATH_DRY" } as never) } : r));
    const l = await reader.tx(XRP.hash, null);
    expect(l).toMatchObject({ result: "tecPATH_DRY" });
    expect((l as { delivered?: unknown }).delivered).toBeUndefined();
  });

  it("a successful transaction whose blob the codec cannot decode still reads, naming nothing delivered", async () => {
    // A transaction type the installed codec does not know (here an unknown TransactionType code), with the payment's
    // own successful metadata: the answer stands, as it did before the delivered amount was derived from the blob.
    const reader = await server((m, p, r) => (m === "tx" && p["transaction"] === XRP.hash && p["binary"] === true ? { ...r, tx: "1200FF" } : r));
    const l = await reader.tx(XRP.hash, null);
    expect(l).toMatchObject({ result: "tesSUCCESS", blob: "1200FF" });
    expect((l as { delivered?: unknown }).delivered).toBeUndefined();
  });
});
