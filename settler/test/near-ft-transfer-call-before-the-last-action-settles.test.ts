// A NEAR payment whose `ft_transfer_call` carrying H to the payee is not its receipt's last action. A receipt's result
// is its last action's, so the token's receipt states nothing of the call's chain; the chain's receipts do: the token's
// receipt lists the receipts it made (`receipt_ids`), the payee's `ft_on_transfer` names the data it sends the token
// (`output_data_receivers`), and the token's callback that takes it (`input_data_ids`) returned what the sender spent
// (NEP-141). `EXPERIMENTAL_tx_status` answers each receipt with its actions and data ids in `receipts`, beside
// `receipts_outcome`. The settler's reader read neither `receipt_ids` nor `receipts`, so lcp named the act as one it
// could not decode and the paid sale never settled. The node here answers in the RPC's documented shapes
// (https://docs.near.org/api-reference/post-changes, post-experimental_tx_status, post-experimental_receipt_to_tx,
// read 2026-12-10), a constructed fixture: the payer's delegate under the presented key and nonce, relayed.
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
const PAYEE: string = O.payTo;
const DELEGATE = V.read.rows[0].ledger.txs.T1.delegate;
const TOKEN: string = DELEGATE.receiverId;
const RELAYER = "relayer.testnet";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
const FEES = "fees.testnet";
const TX = "4Qa8Lr2y1Xh1J5Wz7v6p3nK9cT2mB8sF5dE1gH7jR3uV";
const RECEIPT = "7Hk2wPn4VbR8mZ3qT6yC1xJ5sL9dF2gN4aE7uK3hW8tB";
const TOKEN_RECEIPT = "3Fm9QzX2cV7bN1kL5hJ8gD4sA6pW2eR9tY3uI7oP1qZx";
const ON = "9Ab3Cd5Ef7Gh1Jk3Lm5No7Pq9Rs1Tu3Vw5Xy7Za9Bc2D";
const RESOLVE = "2Zx4Cv6Bn8Mq1Wa3Se5Dr7Ft9Gy2Hu4Jk6Lo8Pz1Xc3V";
const DATA = "5Rt7Yu9Io2Pa4Sd6Fg8Hj1Kl3Zx5Cv7Bn9Mq2We4Rt6Y";
const ISSUED = 200_000_000;
const AT = 200_000_010;
const FINAL = 200_000_050;
const LATEST = 200_000_055;
const MEMO = `lcp:sha256:${V.fixed.H}`;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o), "utf8").toString("base64");
const call = (method: string, args: unknown, deposit: string) => ({ FunctionCall: { method_name: method, args: b64(args), gas: 30_000_000_000_000, deposit } });

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

/**
 * A node whose one access-key change of the payer's account, at `AT`, the delegate's receipt caused, carrying the
 * presented key's nonce: the payer's delegate of two actions, an `ft_transfer_call` of 1000000 to the payee carrying H,
 * then an `ft_transfer` of 1 to another account. The payee's `ft_on_transfer` left 400000 unused, and the token's
 * callback refunded it and returned "600000". Each call is recorded.
 */
async function node(asked: string[]): Promise<string> {
  const actions = [
    call("ft_transfer_call", { receiver_id: PAYEE, amount: "1000000", memo: MEMO, msg: "" }, "1"),
    call("ft_transfer", { receiver_id: FEES, amount: "1" }, "1"),
  ];
  const delegate = {
    sender_id: PAYER,
    receiver_id: TOKEN,
    public_key: DELEGATE.publicKey,
    nonce: Number(DELEGATE.nonce),
    max_block_height: Number(DELEGATE.maxBlockHeight),
    actions,
  };
  const outcome = (id: string, at: number, executor: string, status: object, made: string[]) => ({
    id,
    block_hash: `B${at}`,
    outcome: { executor_id: executor, status, logs: [], receipt_ids: made, gas_burnt: 1, tokens_burnt: "0" },
  });
  const view = (id: string, predecessor: string, receiver: string, acts: object[], inputs: string[], outputs: object[]) => ({
    receipt_id: id,
    predecessor_id: predecessor,
    receiver_id: receiver,
    receipt: { Action: { signer_id: RELAYER, gas_price: "100000000", actions: acts, input_data_ids: inputs, output_data_receivers: outputs } },
  });
  const status = {
    final_execution_status: "FINAL",
    status: { SuccessValue: "" },
    transaction: { signer_id: RELAYER, public_key: RELAYER_KEY, nonce: 1, receiver_id: PAYER, actions: [{ Delegate: { delegate_action: delegate, signature: "ed25519:1" } }], hash: TX },
    receipts_outcome: [
      outcome(RECEIPT, AT, PAYER, { SuccessReceiptId: TOKEN_RECEIPT }, [TOKEN_RECEIPT]),
      outcome(TOKEN_RECEIPT, AT + 1, TOKEN, { SuccessValue: "" }, [ON, RESOLVE]),
      outcome(ON, AT + 2, PAYEE, { SuccessValue: b64("400000") }, []),
      outcome(RESOLVE, AT + 3, TOKEN, { SuccessValue: b64("600000") }, []),
    ],
    receipts: [
      view(RECEIPT, RELAYER, PAYER, [{ Delegate: { delegate_action: delegate, signature: "ed25519:1" } }], [], []),
      view(TOKEN_RECEIPT, PAYER, TOKEN, actions, [], []),
      view(ON, TOKEN, PAYEE, [call("ft_on_transfer", { sender_id: PAYER, amount: "1000000", msg: "" }, "0")], [], [{ data_id: DATA, receiver_id: TOKEN }]),
      view(RESOLVE, TOKEN, TOKEN, [call("ft_resolve_transfer", { sender_id: PAYER, receiver_id: PAYEE, amount: "1000000" }, "0")], [DATA], []),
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
                  ? params["receipt_id"] === RECEIPT
                    ? { result: { transaction_hash: TX, sender_account_id: RELAYER } }
                    : fail("HANDLER_ERROR", "UNKNOWN_RECEIPT")
                  : method === "EXPERIMENTAL_tx_status"
                    ? params["tx_hash"] === TX && params["sender_account_id"] === RELAYER
                      ? { result: status }
                      : fail("HANDLER_ERROR", "UNKNOWN_TRANSACTION")
                    : fail("REQUEST_VALIDATION_ERROR", "METHOD_NOT_FOUND");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const signer = { getRelayerIds: () => [RELAYER] } as unknown as FacilitatorNearSigner;
const payment = { payload: { x402Version: 2, accepted: O, payload: { signedDelegateAction: V.V2.expectSignedDelegateAction } } as PaymentPayload, requirements: O };

describe("a NEAR payment whose ft_transfer_call carrying H is not its receipt's last action, read through the settler's reader", () => {
  it("settles, the call moving what the token's callback returned, partial", async () => {
    const asked: string[] = [];
    const m = nearModule({ network: NETWORK, signer, rpc: await node(asked) });
    const read = await m.record.read(payment, { deadline: performance.now() + 10_000, from: BigInt(ISSUED) });
    expect(read).toEqual({
      outcome: "final",
      answer: {
        state: "settled",
        transaction: TX,
        position: BigInt(AT),
        finality: "final",
        presented: "no",
        signer: PAYER,
        authority: DELEGATE.publicKey,
        foreign: [],
        moved: [
          { asset: TOKEN, amount: "600000", to: PAYEE, partial: true, transaction: TX, place: `${TOKEN_RECEIPT}:0` },
          { asset: TOKEN, amount: "1", to: FEES, transaction: TX, place: `${TOKEN_RECEIPT}:1` },
        ],
      },
    });
    // The exercise: the change's receipt read back to its transaction, and that transaction read with its signer.
    expect(asked).toContain("EXPERIMENTAL_receipt_to_tx");
    expect(asked).toContain(`EXPERIMENTAL_tx_status ${RELAYER}`);
  });
});
