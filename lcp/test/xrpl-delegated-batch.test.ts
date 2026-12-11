// Replays fixtures/xrpl-delegated-batch-testnet.json: two x402/exact/xrpl payments the buyer signed and never submitted,
// whose Sequence a delegated Payment and an inner Batch Payment of the buyer's account took, read through rippled's
// recorded answers on the XRPL Testnet. The recording holds no `account_info` at the ledger before the search's start,
// which the proof of absence reads (the profile x402-exact-xrpl, rule 15), and the public testnet has since been reset,
// so it cannot be recorded: the recorded read proves no absence, and the read that does takes the buyer's account
// before the search as the first recorded transaction of the buyer's signed it, constructed beside the recording. The reader answers as XrplReader documents: `tx` and `account_tx` in binary
// form, each transaction's result, delivered amount, channels and ParentBatchID read from its metadata
// (ripple-binary-codec), and its hash, which rippled's binary `account_tx` on API version 2 does not name, SHA-512Half
// over `TXN\0` and its blob.
import { readFileSync } from "node:fs";
import { decode } from "ripple-binary-codec";
import { expect, it } from "vitest";
import type { AtrHash } from "../src/index.js";
import { ReaderError } from "../src/evm.js";
import { decodeBlob, xrplStatus, type XrplLanded, type XrplReader } from "../src/xrpl.js";
import { signedOf } from "../src/internal/xrpl.js";
import { ISSUE_HASH, issuedAt } from "./fixtures/xrpl-position.js";
import { txHash } from "./fixtures/xrpl-reader.js";

interface Call {
  request: { method: string; params: [Record<string, unknown>] };
  answer: { result: Record<string, unknown> };
}
const F = JSON.parse(readFileSync(new URL("./fixtures/xrpl-delegated-batch-testnet.json", import.meta.url), "utf8")) as {
  buyer: string;
  payee: string;
  delegate: string;
  delegated: string;
  batch: string;
  innerPayments: [string, string];
  /** Each payment, its H, and the issue ledger its option states as its position at issue (`fromLedger`). */
  reads: { name: "delegated" | "batch"; blob: string; h: AtrHash; fromLedger: number }[];
  calls: Call[];
};

function rpc(method: string, params: Record<string, unknown>): Record<string, unknown> {
  const key = JSON.stringify({ method, params: [{ ...params, api_version: 2 }] });
  const c = F.calls.find((x) => JSON.stringify(x.request) === key);
  if (c === undefined) throw new Error(`no recorded answer for ${key}`);
  return c.answer.result;
}

interface Node {
  LedgerEntryType?: string;
  LedgerIndex?: string;
}
function landedOf(blob: string, metaBlob: string, ledgerIndex: number, validated: boolean, hash?: string): XrplLanded {
  const m = decode(metaBlob) as unknown as { TransactionResult: string; DeliveredAmount?: XrplLanded["delivered"]; ParentBatchID?: string; AffectedNodes?: Record<string, Node>[] };
  const channels = (kind: string) =>
    (m.AffectedNodes ?? []).flatMap((n) => (n[kind]?.LedgerEntryType === "PayChannel" ? [n[kind]!.LedgerIndex!] : []));
  return {
    hash: hash ?? txHash(blob),
    validated,
    ledgerIndex,
    result: m.TransactionResult,
    blob,
    ...(m.DeliveredAmount === undefined ? {} : { delivered: m.DeliveredAmount }),
    createdChannels: channels("CreatedNode"),
    deletedChannels: channels("DeletedNode"),
    ...(m.ParentBatchID === undefined ? {} : { parent: m.ParentBatchID }),
  };
}

interface Binary {
  tx_blob: string;
  meta_blob: string;
  ledger_index: number;
  validated?: boolean;
  hash?: string;
}
const reader: XrplReader = {
  network: "xrpl:1",
  async server() {
    const info = rpc("server_info", {})["info"] as { validated_ledger: { seq: number }; complete_ledgers: string; network_id: number };
    const validated = info.validated_ledger.seq;
    return { validated, completeLedgers: info.complete_ledgers, networkId: info.network_id };
  },
  async tx(hash, range) {
    const r = rpc("tx", { transaction: hash, binary: true, ...(range ? { min_ledger: range.min, max_ledger: range.max } : {}) });
    if (r["error"] === "txnNotFound") return { notFound: true, searchedAll: r["searched_all"] === true };
    const t = r as unknown as Binary;
    return landedOf(t.tx_blob, t.meta_blob, t.ledger_index, t.validated === true, t.hash);
  },
  async accountTx(account, range, marker) {
    const r = rpc("account_tx", {
      account,
      ledger_index_min: range.min,
      ledger_index_max: range.max,
      binary: true,
      forward: true,
      ...(marker === undefined ? {} : { marker }),
    });
    const transactions = (r["transactions"] as Binary[]).map((t) => landedOf(t.tx_blob, t.meta_blob, t.ledger_index, t.validated === true));
    return { transactions, min: r["ledger_index_min"] as number, max: r["ledger_index_max"] as number, ...(r["marker"] === undefined ? {} : { marker: r["marker"] as { ledger: number; seq: number } }) };
  },
  async accountInfo(account, ledger) {
    const r = rpc("account_info", { account, ledger_index: ledger });
    const data = r["account_data"] as { Sequence: number; TicketCount?: number };
    return { sequence: data.Sequence, tickets: data.TicketCount ?? 0, ledgerIndex: r["ledger_index"] as number };
  },
  // Constructed: the recording holds no `ledger` call, and the Testnet it was made on has been reset since, so the
  // issue ledger is answered under the hash the references state.
  ledger: async (index) => ({ ledgerIndex: index, hash: ISSUE_HASH }),
  ticket: async () => {
    throw new Error("no ticket read is recorded");
  },
  channel: async () => {
    throw new Error("no channel read is recorded");
  },
};

/** The recorded transactions of the buyer's account that `account_tx` lists, decoded. */
const LISTED = (F.calls.find((c) => c.request.method === "account_tx")!.answer.result["transactions"] as Binary[]).map((t) => ({
  tx: decode(t.tx_blob) as unknown as { Account: string; Sequence: number; TransactionType: string },
  ledger: t.ledger_index,
}));
const FIRST = LISTED[0]!;
/**
 * The recorded answers, and `account_info` at the ledger before the search's start answering the buyer's account as
 * the first recorded transaction of its own signed it: its Sequence, and no ticket, the recording holding none.
 */
const before = (fromLedger: number): XrplReader => ({
  ...reader,
  async accountInfo(account, ledger) {
    if (ledger === fromLedger - 1 && account === F.buyer) return { sequence: FIRST.tx.Sequence, tickets: 0, ledgerIndex: ledger };
    return reader.accountInfo(account, ledger);
  },
});

it("the recorded transactions of the buyer's account each take one of its sequence numbers, a delegated Payment and both inner Batch Payments among them", async () => {
  const validated = rpc("account_info", { account: F.buyer, ledger_index: "validated" })["account_data"] as { Sequence: number };
  expect(LISTED.map((l) => [l.tx.TransactionType, l.tx.Account, l.tx.Sequence])).toStrictEqual(
    ["DelegateSet", "Payment", "Batch", "Payment", "Payment"].map((type, i) => [type, F.buyer, FIRST.tx.Sequence + i]),
  );
  expect(validated.Sequence).toBe(FIRST.tx.Sequence + LISTED.length);
});

// The transaction that took each payment's Sequence, its signer and the authority it acted under.
const TOOK = {
  delegated: { transaction: F.delegated, signer: F.delegate, authority: `Delegate for ${F.buyer}` },
  batch: { transaction: F.innerPayments[0], signer: F.buyer, authority: `inner Batch of ${F.batch}` },
};

it.each(F.reads)("a search read whole proves absence by the buyer's account: its $name transaction took the payment's Sequence", async (r) => {
  const decoded = await decodeBlob(r.blob);
  if ("code" in decoded) throw new Error(decoded.code);
  const signed = await signedOf(decoded.tx);
  if (signed === undefined) throw new Error("the blob names no instrument");
  const ref = { network: "xrpl:1" as const, transaction: txHash(r.blob), h: r.h, payee: F.payee, signed, position: issuedAt(r.fromLedger) };
  const status = await xrplStatus(ref, before(r.fromLedger), { act: "payment", finality: "validated" });
  expect(status).toMatchObject({ state: "failed", reason: "instrument-consumed", finality: "validated", ...TOOK[r.name], foreign: [] });
  // The recorded answers alone: the account before the search unread, the listing proves no absence.
  expect(await xrplStatus(ref, reader, { act: "payment", finality: "validated" })).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
});

// Over the same recorded answers, an `account_tx` as rippled answers it past the validated ledger. rippled's
// `account_tx` reads validated ledgers only: asked for a range ending past the validated ledger, on API version 1 it
// answers the range up to the validated ledger and names that as its `ledger_index_max`, and on version 2 it refuses
// the request `lgrIdxMalformed` (rippled's src/xrpld/rpc/handlers/account/AccountTx.cpp, its checks of
// `ledger_index_max` against the validated range). The read searches to `validated`, so it reads the recorded history
// whole and answers as above, on both versions.
it.each([1, 2] as const)("API version %i: the search ends at the validated ledger", async (version) => {
  const r = F.reads.find((x) => x.name === "delegated")!;
  const asked: number[] = [];
  const open: XrplReader = {
    ...before(r.fromLedger),
    async accountTx(account, range, marker) {
      asked.push(range.max);
      const validated = (await reader.server()).validated;
      if (range.max <= validated) return reader.accountTx(account, range, marker);
      if (version === 2) throw new ReaderError("history", "account_tx: lgrIdxMalformed");
      return reader.accountTx(account, { min: range.min, max: validated }, marker);
    },
  };
  const decoded = await decodeBlob(r.blob);
  if ("code" in decoded) throw new Error(decoded.code);
  const signed = await signedOf(decoded.tx);
  if (signed === undefined) throw new Error("the blob names no instrument");
  const ref = { network: "xrpl:1" as const, transaction: txHash(r.blob), h: r.h, payee: F.payee, signed, position: issuedAt(r.fromLedger) };
  const status = await xrplStatus(ref, open, { act: "payment", finality: "validated" });
  expect(status).toMatchObject({ state: "failed", reason: "instrument-consumed", finality: "validated", ...TOOK.delegated, foreign: [] });
  expect(asked).toStrictEqual([(await reader.server()).validated]);
});
