// A client retry under one H on x402/exact/xrpl, through the XRPL module's record as the core drives it: each `read`
// given back the search position the read before answered, and no position of the settler's own (the model is
// solana-position.test.ts). The payment presented is lcp's vector V2 (vectors/x402-exact-xrpl.json), Sequence 7,
// LastLedgerSequence 1000, which never lands. Before the claim, the client's first transaction under the same H landed
// in ledger 980: V2's payment at Sequence 6, constructed (its signature V2's, which no read checks), so that it is the
// first the client sent, whose answer never reached it. The server's validated ledger is 1010, past V2's last ledger.
//
// The settler used to read the validated ledger at the claim, 990, and give lcp's read that ledger as the start of its
// search, which the read takes as the caller's statement that nothing asked about precedes it: `account_tx` from 990
// never met the first transaction, V2's Sequence stood unconsumed with its window passed, and the read proved it whole
// and answered `failed`, `instrument-unused`, for a sale that was paid. The control row gives the read that start, as
// the option's own position, and holds that answer; the option's position at issue, ledger 950, before the first
// transaction, is the one the read now takes, and it settles on the first transaction. The server answers rippled's
// JSON-RPC, API version 1, binary.
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { decode, encode, hashes } from "xrpl";
import { afterEach, describe, expect, it } from "vitest";
import type { ChainRead } from "../src/module.js";
import { xrplRegistration } from "../src/modules/xrpl/index.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const NETWORK = "xrpl:1" as const;
const PAYER: string = V.fixed.payer;
/** The ledger the client's first transaction landed in, and the server's validated ledger. */
const FIRST_AT = 980;
const VALIDATED = 1010;
/** A ledger's hash, as the server names it: constructed, the index's digits repeated, upper case. */
const hashAt = (n: number) => String(n).padStart(4, "0").repeat(16);

/** The client's first transaction: V2's payment at the Sequence before it. */
const FIRST = (() => {
  const blob = encode({ ...(decode(V.V2.blob) as object), Sequence: 6 } as never);
  return { blob, hash: hashes.hashSignedTx(blob) };
})();
const RETRY_HASH = hashes.hashSignedTx(V.V2.blob);
/** The metadata of a Payment of drops that succeeded, as rippled serializes it. */
const META = encode({ TransactionIndex: 3, TransactionResult: "tesSUCCESS", AffectedNodes: [] } as never);

function answer(method: string, p: Record<string, unknown>): unknown {
  switch (method) {
    case "server_info":
      return { info: { complete_ledgers: `900-${VALIDATED}`, network_id: 1, validated_ledger: { seq: VALIDATED } }, status: "success" };
    case "ledger": {
      const n = p["ledger_index"] === "validated" ? VALIDATED : Number(p["ledger_index"]);
      return n > VALIDATED ? { error: "lgrNotFound", status: "error" } : { ledger_index: n, ledger_hash: hashAt(n), validated: true, status: "success" };
    }
    case "account_info": {
      // The payer's Sequence is 7: the first transaction took 6, and V2's 7 stands unconsumed.
      const at = p["ledger_index"] === "current" ? VALIDATED + 1 : p["ledger_index"] === "validated" ? VALIDATED : Number(p["ledger_index"]);
      return { account_data: { Account: p["account"], Sequence: at > FIRST_AT ? 7 : 6, Flags: 0 }, ledger_index: at, validated: at <= VALIDATED, status: "success" };
    }
    case "account_objects":
      return { account_objects: [], status: "success" };
    case "tx":
      return p["transaction"] === FIRST.hash
        ? { tx: FIRST.blob, meta: META, hash: FIRST.hash, ledger_index: FIRST_AT, validated: true, status: "success" }
        : { error: "txnNotFound", searched_all: true, status: "error" };
    case "account_tx": {
      const [min, max] = [p["ledger_index_min"] as number, p["ledger_index_max"] as number];
      const transactions = p["account"] === PAYER && min <= FIRST_AT && FIRST_AT <= max ? [{ tx_blob: FIRST.blob, meta: META, hash: FIRST.hash, ledger_index: FIRST_AT, validated: true }] : [];
      return { account: p["account"], ledger_index_min: min, ledger_index_max: max, transactions, validated: true, status: "success" };
    }
    default:
      return { error: "unknownCmd", status: "error" };
  }
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** V2's payment under its option stating `at` as its position at issue, as the seller writes it. */
function retryAt(at: number): { payload: PaymentPayload; requirements: PaymentRequirements } {
  const requirements = { ...V.V2.accepted, extra: { ...V.V2.accepted.extra, legalContextPosition: { number: String(at), hash: hashAt(at) } } } as PaymentRequirements;
  return { payload: { x402Version: 2, accepted: requirements, payload: { signedTxBlob: V.V2.blob } } as PaymentPayload, requirements };
}

/** The record as the core drives it: each read given the search position the read before answered, until final or none. */
async function readAt(at: number): Promise<ChainRead> {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    return { result: answer(method, params[0] ?? {}) };
  });
  const { module } = xrplRegistration({ network: NETWORK, node: node.url, waitMs: 1_000 });
  const p = retryAt(at);
  let search: unknown;
  for (let i = 0; i < 40; i++) {
    const read = await module.record.read(p, { deadline: performance.now() + 10_000, ...(search === undefined ? {} : { search }) });
    search = (read.answer as { search?: unknown }).search;
    if (read.outcome === "final" || search === undefined) return read;
  }
  throw new Error("the read never ended");
}

describe("x402/exact/xrpl: a client retry under one H whose first transaction landed before the claim", () => {
  it("control: the read started at the validated ledger at the claim, 990, past the first transaction, answers failed for the paid sale", async () => {
    const read = await readAt(990);
    expect(read.answer).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(node!.calls.some((c) => (c.body as { method: string }).method === "account_tx")).toBe(true);
  });

  it("reads from the option's position at issue, 950, and settles on the first transaction, another message under the same H: never failed", async () => {
    const read = await readAt(950);
    expect(read).toMatchObject({ outcome: "final", answer: { state: "settled", transaction: FIRST.hash, presented: "no" } });
    expect(RETRY_HASH).not.toBe(FIRST.hash);
  });
});
