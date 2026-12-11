// The NEAR reader read every answer within the settler's fixed bound, 4 MiB. `EXPERIMENTAL_tx_status` answers a
// transaction with every receipt it made, and a function call's arguments stand in it three times where a relayer runs
// the payer's delegate action: in the transaction, in the delegate's receipt and in the token's. NEAR admits a
// transaction of 1,572,864 bytes (`max_transaction_size`, nearcore 2.15.1,
// `core/parameters/res/runtime_configs/parameters.yaml` L336), so a valid payment's answer was over the bound on every
// read, and the sale never settled. The answer is read whole now, as the chain sized it.
//
// The node is constructed, in the RPC's documented shapes
// (https://docs.near.org/api-reference/post-experimental_tx_status): a relayed delegate whose `ft_transfer` arguments
// are 1,400,000 bytes long, its two receipts run in one block.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { NODE_MAX_BYTES } from "../src/http.js";
import { nearReader } from "../src/modules/near/index.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

const ARGS = Buffer.from(JSON.stringify({ receiver_id: "merchant.testnet", amount: "1", memo: "m", pad: "x".repeat(1_400_000) })).toString("base64");
const CALL = { FunctionCall: { method_name: "ft_transfer", args: ARGS, gas: 30_000_000_000_000, deposit: "1" } };
const DELEGATE = { sender_id: "payer.testnet", receiver_id: "usdc.testnet", public_key: "ed25519:k", nonce: 7, max_block_height: 900, actions: [CALL] };
const receipt = (id: string, actions: unknown[]) => ({
  receipt_id: id,
  predecessor_id: "relayer.testnet",
  receiver_id: "payer.testnet",
  receipt: { Action: { signer_id: "relayer.testnet", signer_public_key: "ed25519:r", gas_price: "1", output_data_receivers: [], input_data_ids: [], actions } },
});
const outcome = (id: string, executor: string, status: object, made: string[]) => ({ id, block_hash: "B", outcome: { executor_id: executor, status, logs: [], receipt_ids: made } });
const STATUS = {
  final_execution_status: "FINAL",
  status: { SuccessValue: "" },
  transaction: { signer_id: "relayer.testnet", public_key: "ed25519:r", nonce: 1, receiver_id: "payer.testnet", actions: [{ Delegate: { delegate_action: DELEGATE, signature: "ed25519:s" } }], hash: "T" },
  receipts: [receipt("R1", [{ Delegate: { delegate_action: DELEGATE, signature: "ed25519:s" } }]), receipt("R2", [CALL])],
  receipts_outcome: [outcome("R1", "payer.testnet", { SuccessReceiptId: "R2" }, ["R2"]), outcome("R2", "usdc.testnet", { SuccessValue: "" }, [])],
};

describe("the NEAR reader's answer to a transaction's status", () => {
  it("is read whole though it is past the settler's bound on an answer, and each block is asked once", async () => {
    const asked: string[] = [];
    let sent = 0;
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        asked.push(method);
        const text = JSON.stringify({ jsonrpc: "2.0", id, result: method === "block" ? { header: { height: 500 } } : STATUS });
        if (method !== "block") sent = text.length;
        res.writeHead(200, { "content-type": "application/json" }).end(text);
      });
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    const reader = nearReader("near:testnet", `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, performance.now() + 30_000);
    const o = await reader.txStatus("T", "relayer.testnet");
    // The exercise: the answer the node sent was past the bound every other answer is held to.
    expect(sent).toBeGreaterThan(NODE_MAX_BYTES);
    expect(o?.delegate?.actions[0]?.argsBase64).toBe(ARGS);
    expect(o?.receipts.map((r) => [r.id, r.outcome, r.height])).toEqual([["R1", "success", 500n], ["R2", "success", 500n]]);
    expect(asked).toEqual(["EXPERIMENTAL_tx_status", "block"]);
  });
});
