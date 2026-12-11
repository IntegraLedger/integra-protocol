// A payment on `x402/exact/xrpl` that already landed, under an option that states no position at issue, as every option
// of a stock seller's is: the settler's check refuses it, its Sequence taken, and `/settle` answers the payment's own
// transaction, which lcp's read finds with no position to search from (read-status rule 18): by the hash presented, and,
// where the copy another quorum signed landed in place of the one presented, by the payer's account_tx from the earliest
// ledger the server holds. lcp's vectors x402-exact-xrpl.json: V2's payment, and the two copies of one multisigned
// payment. The server answers rippled's JSON-RPC, API version 1, each transaction in a binary answer's members.
import { readFileSync } from "node:fs";
import type { PaymentRequirements } from "@x402/core/types";
import { encode } from "xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { serveSettler } from "../src/core.js";
import { listed } from "../src/modules/index.js";
import { starter } from "../src/modules/xrpl/index.js";
import { CREDENTIAL, serving, type Serving } from "./routes.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const NETWORK = "xrpl:1" as const;
/** The multisigned rows' signers, as the vector file names them. */
const SIGNERS = ["rPPdduC9MRTrXZP1J7MQyEKKEYiFigWZ6Q", "rfPaNmieF15VqV752Q8qAc6ugtkKhWsA2R", "rH9ESAdrFfDAZtCZGa7JiwNJfKnC6CmGFQ"];
const VALIDATED = 990;
/** The earliest ledger the server holds. */
const EARLIEST = 900;
/** The ledger the payment landed in. */
const LANDED = 985;

/** The metadata of a Payment of drops that succeeded, as rippled serializes it. */
const META = encode({ TransactionIndex: 3, TransactionResult: "tesSUCCESS", AffectedNodes: [] } as never);

let node: Stub | undefined;
let settler: Serving | undefined;
afterEach(async () => {
  await settler?.close();
  await node?.close();
  settler = node = undefined;
});

/** rippled's answers once the transaction of `blob`, `hash` by its hash, landed in `LANDED`: the payer's Sequence is past the signed one. */
function answer(method: string, p: Record<string, unknown>, blob: string, hash: string): unknown {
  switch (method) {
    case "server_info":
      return { info: { complete_ledgers: `${EARLIEST}-${VALIDATED}`, network_id: 1, validated_ledger: { seq: VALIDATED } }, status: "success" };
    case "ledger":
      return { ledger_index: VALIDATED, validated: true, status: "success" };
    case "account_info":
      return { account_data: { Account: p["account"], Sequence: 8, Flags: 0 }, ledger_index: p["ledger_index"] === "current" ? VALIDATED + 1 : VALIDATED, validated: p["ledger_index"] !== "current", status: "success" };
    case "account_objects":
      return {
        account_objects: [{ LedgerEntryType: "SignerList", SignerQuorum: 2, SignerEntries: SIGNERS.map((a) => ({ SignerEntry: { Account: a, SignerWeight: 1 } })) }],
        status: "success",
      };
    case "tx":
      return p["transaction"] === hash
        ? { tx: blob, meta: META, hash, ledger_index: LANDED, validated: true, status: "success" }
        : { error: "txnNotFound", status: "error" };
    case "account_tx": {
      const [min, max] = [p["ledger_index_min"] as number, p["ledger_index_max"] as number];
      const transactions = min <= LANDED && LANDED <= max ? [{ tx_blob: blob, meta: META, hash, ledger_index: LANDED, validated: true }] : [];
      return { account: p["account"], ledger_index_min: min, ledger_index_max: max, transactions, validated: true, status: "success" };
    }
    default:
      return { error: "unknownCmd", status: "error" };
  }
}

/** The settler over a server that holds the transaction of `blob`. */
async function serve(blob: string, hash: string): Promise<Serving> {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    return { result: answer(method, params[0] ?? {}, blob, hash) };
  });
  const xrpl = [{ network: NETWORK, node: node.url, waitMs: 5_000 }];
  const LIST = [listed("xrpl", async () => ({ starter }))] as const;
  settler = await serving((port, url) =>
    serveSettler({ listen: `127.0.0.1:${port}`, store: { url }, settleWaitMs: 5_000, credential: CREDENTIAL, operatorLog: () => {}, xrpl }, LIST),
  );
  return settler;
}

const calls = (method: string): Record<string, unknown>[] =>
  node!.calls.flatMap((c) => {
    const b = c.body as { method: string; params: Record<string, unknown>[] };
    return b.method === method ? [b.params[0] ?? {}] : [];
  });

/** `/settle` of the payment `blob` presents under V2's option, which states no position at issue. */
async function settled(s: Serving, blob: string): Promise<unknown> {
  const accepted: PaymentRequirements = V.V2.accepted;
  expect(accepted.extra).not.toHaveProperty("legalContextPosition");
  return s.settle({ x402Version: 2, paymentPayload: { x402Version: 2, accepted, payload: { signedTxBlob: blob } }, paymentRequirements: accepted });
}

describe("x402/exact/xrpl: a payment that already landed, its option stating no position at issue", () => {
  it("a payment signed with one key: /settle names the transaction it landed in, and submits nothing", async () => {
    const hash = V.V2.expectReference.transaction as string;
    const s = await serve(V.V2.blob, hash);
    expect(await settled(s, V.V2.blob)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(calls("submit")).toEqual([]);
  });

  it("a multisigned payment whose other copy landed: /settle names that copy's transaction, found in account_tx from the earliest ledger the server holds", async () => {
    const [three, two] = V.multisigned.rows as { blob: string; hash: string }[];
    const s = await serve(three!.blob, three!.hash);
    expect(await settled(s, two!.blob)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: three!.hash, network: NETWORK });
    expect(calls("tx").map((p) => p["transaction"])).toEqual([two!.hash]);
    expect(calls("account_tx").map((p) => p["ledger_index_min"])).toEqual([EARLIEST]);
    expect(calls("submit")).toEqual([]);
  });
});
