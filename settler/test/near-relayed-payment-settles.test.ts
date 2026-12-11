// A NEAR payment relayed as x402's NEAR scheme relays it: the relayer's transaction carries the payer's NEP-366
// delegate action, and the payer's access-key nonce moves when the delegate's receipt runs, so the RPC's `changes` gives
// that change a receipt as its cause (`receipt_processing`), never a transaction. The settler's reader named only a
// change a transaction caused, and read the transaction the settler relayed, its hint, with no `sender_account_id`,
// which the RPC refuses: the search stopped at the payer's own change, `history-gap`, and the paid sale never settled.
// The reader now reads that receipt back to its transaction (`EXPERIMENTAL_receipt_to_tx`), and reads a transaction
// named without its signer as each relayer account signed it; lcp names a change by a transaction it read whose outcome
// lists the change's receipt. The node here answers in the RPC's documented shapes
// (https://docs.near.org/api-reference/post-changes, post-experimental_tx_status, post-experimental_receipt_to_tx,
// read 2026-12-10), a constructed fixture whose delegate is lcp's V2 vector's, signed with the vector's seed.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import type { FacilitatorNearSigner } from "@x402/near";
import { afterEach, describe, expect, it } from "vitest";
import { nearModule } from "../src/modules/near/index.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-near.json", import.meta.url), "utf8"));
const NETWORK = V.fixed.O.network as "near:testnet";
const O: PaymentRequirements = V.fixed.O;
const PAYER: string = V.fixed.payer;
/** The presented delegate, run by the relayer's transaction, as V2 signs it (the vector's first read row). */
const DELEGATE = V.read.rows[0].ledger.txs.T1.delegate;
const RELAYER = "relayer.testnet";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
/** The relayer's transaction, the delegate's receipt it made, and the token's receipt that ran the delegate's call. */
const TX = "9h7gq1tCuBVTp1tZ8bQ6fnA6jEZXdQ3JDKnQ6Wq3dXn5";
const RECEIPT = "6s3mWXMvBn4FbFkEVhuoWrBLPGGPWV6gKDkGvLCEnKPq";
const TOKEN_RECEIPT = "Gm5L2NXTiG1Up1hjU7UHnvjsCVNHy2WM2r1nQr1mFZ2W";
const ISSUED = 200_000_000;
const AT = 200_000_010;
const FINAL = 200_000_050;
const LATEST = 200_000_055;

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

/**
 * A node holding blocks from the issue to `LATEST`, whose one access-key change of the payer's account, at `AT`, the
 * delegate's receipt caused. `toTx` is how it answers `EXPERIMENTAL_receipt_to_tx`: the relayer's transaction, or
 * `UNSUPPORTED`, as a node that keeps no receipt-to-transaction index and finds none answers. Each call is recorded.
 */
async function node(toTx: "reads" | "unsupported", asked: string[]): Promise<string> {
  const delegate = {
    sender_id: DELEGATE.senderId,
    receiver_id: DELEGATE.receiverId,
    public_key: DELEGATE.publicKey,
    nonce: Number(DELEGATE.nonce),
    max_block_height: Number(DELEGATE.maxBlockHeight),
    actions: DELEGATE.actions.map((a: { methodName: string; argsBase64: string; gas: string; deposit: string }) => ({
      FunctionCall: { method_name: a.methodName, args: a.argsBase64, gas: Number(a.gas), deposit: a.deposit },
    })),
  };
  const status = {
    final_execution_status: "FINAL",
    status: { SuccessValue: "" },
    transaction: { signer_id: RELAYER, public_key: RELAYER_KEY, nonce: 1, receiver_id: PAYER, actions: [{ Delegate: { delegate_action: delegate, signature: "ed25519:1" } }], hash: TX },
    receipts_outcome: [
      { id: RECEIPT, block_hash: `B${AT}`, outcome: { executor_id: PAYER, status: { SuccessReceiptId: TOKEN_RECEIPT }, logs: [], receipt_ids: [TOKEN_RECEIPT] } },
      { id: TOKEN_RECEIPT, block_hash: `B${AT + 1}`, outcome: { executor_id: DELEGATE.receiverId, status: { SuccessValue: "" }, logs: [], receipt_ids: [] } },
    ],
  };
  const change = {
    type: "access_key_update",
    cause: { type: "receipt_processing", receipt_hash: RECEIPT },
    change: { account_id: PAYER, public_key: DELEGATE.publicKey, access_key: { nonce: Number(DELEGATE.nonce), permission: "FullAccess" } },
  };
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: Record<string, unknown> };
      asked.push(method === "EXPERIMENTAL_tx_status" ? `${method} ${String(params["sender_account_id"])}` : method);
      const fail = (name: string, cause: string) => ({ error: { name, cause: { name: cause, info: {} } } });
      const answer =
        method === "status"
          ? { result: { sync_info: { earliest_block_height: ISSUED - 1_000, latest_block_height: LATEST } } }
          : method === "block"
            ? { result: { header: { height: params["finality"] === "final" ? FINAL : Number(String(params["block_id"]).slice(1)) } } }
            : method === "query"
              ? { result: { nonce: Number(DELEGATE.nonce), block_height: params["finality"] === "final" ? FINAL : LATEST, permission: "FullAccess" } }
              : method === "EXPERIMENTAL_changes"
                ? { result: { block_hash: `B${String(params["block_id"])}`, changes: params["block_id"] === AT ? [change] : [] } }
                : method === "EXPERIMENTAL_receipt_to_tx"
                  ? toTx === "reads" && params["receipt_id"] === RECEIPT
                    ? { result: { transaction_hash: TX, sender_account_id: RELAYER } }
                    : fail("HANDLER_ERROR", "UNSUPPORTED")
                  : method === "EXPERIMENTAL_tx_status"
                    ? // The RPC reads a transaction by its hash only with its signer's account.
                      params["sender_account_id"] === undefined
                      ? fail("REQUEST_VALIDATION_ERROR", "PARSE_ERROR")
                      : params["tx_hash"] === TX && params["sender_account_id"] === RELAYER
                        ? { result: status }
                        : fail("HANDLER_ERROR", "UNKNOWN_TRANSACTION")
                    : fail("REQUEST_VALIDATION_ERROR", "METHOD_NOT_FOUND");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

/** The module's signer: the relayer's account is all the read takes of it. */
const signer = { getRelayerIds: () => [RELAYER] } as unknown as FacilitatorNearSigner;
const payment = { payload: { x402Version: 2, accepted: O, payload: { signedDelegateAction: V.V2.expectSignedDelegateAction } } as PaymentPayload, requirements: O };
const settled = {
  state: "settled",
  transaction: TX,
  position: BigInt(AT),
  finality: "final",
  presented: "yes",
  signer: PAYER,
  authority: DELEGATE.publicKey,
  foreign: [],
  // What moved as the vector's settled row states it, named by this node's transaction and token receipt.
  moved: V.read.rows[0].expect.payment.moved.map((m: object) => ({ ...m, transaction: TX, place: `${TOKEN_RECEIPT}:0` })),
};

describe("a relayed NEAR payment carrying H to the payee, read through the settler's reader", () => {
  it("settles by the search alone, the change its receipt caused read back to the relayer's transaction", async () => {
    const asked: string[] = [];
    const m = nearModule({ network: NETWORK, signer, rpc: await node("reads", asked) });
    const read = await m.record.read(payment, { deadline: performance.now() + 10_000 });
    expect(read).toEqual({ outcome: "final", answer: settled });
    // The exercise: the change's receipt read back to its transaction, and that transaction read with its signer.
    expect(asked).toContain("EXPERIMENTAL_receipt_to_tx");
    expect(asked).toContain(`EXPERIMENTAL_tx_status ${RELAYER}`);
  });

  it("settles through the transaction the settler relayed, read with its relayer's account, where the node reads no receipt back", async () => {
    const asked: string[] = [];
    const m = nearModule({ network: NETWORK, signer, rpc: await node("unsupported", asked) });
    const read = await m.record.read(payment, { deadline: performance.now() + 10_000, transaction: TX });
    expect(read).toEqual({ outcome: "final", answer: settled });
    expect(asked).toContain("EXPERIMENTAL_receipt_to_tx");
    expect(asked.filter((a) => a.startsWith("EXPERIMENTAL_tx_status"))).toEqual([`EXPERIMENTAL_tx_status ${RELAYER}`]);
  });
});

// A client retry's shape on NEAR: the payment landed at 200,000,010, after the option was issued at 200,000,000 and
// before the claim, when the final block was 200,000,050. The settler used to read that final block at the claim and
// start lcp's read after it, which never meets the change; the read now starts at the position at issue the option
// states, which NEAR's read holds to no hash, since no failed answer rests on it.
describe("a NEAR payment that landed between the option's issue and the claim, read from the position at issue the option states", () => {
  /** The payment under its option stating `at` as its position at issue, a height and a block hash, as the seller writes it. */
  const stating = (at: number) => {
    const option = { ...O, extra: { ...O.extra, legalContextPosition: { number: String(at), hash: "11111111111111111111111111111111" } } } as PaymentRequirements;
    return { payload: { ...payment.payload, accepted: option } as PaymentPayload, requirements: option };
  };

  it("control: started after the final block at the claim, 200,000,050, the read never meets the payment, and never settles", async () => {
    const asked: string[] = [];
    const m = nearModule({ network: NETWORK, signer, rpc: await node("reads", asked) });
    const read = await m.record.read(stating(FINAL), { deadline: performance.now() + 10_000 });
    // The search from 200,000,051 to the final block holds no change of the payer's key: the sale, though paid, waits.
    expect(read).toMatchObject({ outcome: "live", answer: { state: "pending", reason: "search-incomplete", search: { height: BigInt(FINAL) } } });
  });

  it("started at the option's position at issue, 200,000,000, below the payment: settled", async () => {
    const asked: string[] = [];
    const m = nearModule({ network: NETWORK, signer, rpc: await node("reads", asked) });
    const read = await m.record.read(stating(ISSUED), { deadline: performance.now() + 10_000 });
    expect(read).toEqual({ outcome: "final", answer: settled });
  });
});
