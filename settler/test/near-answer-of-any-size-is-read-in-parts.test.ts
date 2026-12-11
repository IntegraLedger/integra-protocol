// `EXPERIMENTAL_tx_status` answers a transaction with every receipt it made, with its arguments and the value it
// returned. NEAR lets one transaction return some 300 MB of them, for about 0.1 NEAR: up to 1 PGas
// (`max_total_prepaid_gas`), each receipt of at most 4,194,304 bytes (`max_receipt_size`) and returning as many
// (`max_length_returned_data`; nearcore 2.15.1, core/parameters/res/runtime_configs/parameters.yaml). The reader held
// the answer whole, and lcp's read kept each one's returned values, so a payer whose contract returned that much ended
// the settler's process, and every network's settlements with it, each time the payer's transactions were read. The
// answer is read one receipt at a time now, and of each only what lcp reads is kept.
//
// The node is constructed, in the RPC's documented shapes
// (https://docs.near.org/api-reference/post-experimental_tx_status).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { NODE_MAX_BYTES } from "../src/http.js";
import { JsonParts } from "../src/json-parts.js";
import { nearModule, nearReader } from "../src/modules/near/index.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

const base64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64");
const call = (method: string, args: string) => ({ FunctionCall: { method_name: method, args, gas: 30_000_000_000_000, deposit: "1" } });
const ARGS = base64({ receiver_id: "merchant.testnet", amount: "1", memo: "m" });
const DELEGATE = { sender_id: "payer.testnet", receiver_id: "usdc.testnet", public_key: "ed25519:k", nonce: 7, max_block_height: 900, actions: [call("ft_transfer_call", ARGS), call("ft_transfer", ARGS)] };
/** The base64 of the largest value a receipt returns. */
const LARGEST = Buffer.alloc(4_194_304, 0x31).toString("base64");
const receipt = (id: string, actions: unknown[]) => ({
  receipt_id: id,
  predecessor_id: "relayer.testnet",
  receiver_id: "payer.testnet",
  receipt: { Action: { signer_id: "relayer.testnet", signer_public_key: "ed25519:r", gas_price: "1", output_data_receivers: [{ data_id: "D", receiver_id: "usdc.testnet" }], input_data_ids: [], actions } },
});
const outcome = (id: string, executor: string, status: object, made: string[]) => ({ id, block_hash: "B", outcome: { executor_id: executor, status, logs: ["l"], receipt_ids: made, tokens_burnt: "10" } });
/** The payer's contract's receipts, each returning the largest value and given the largest arguments. */
const MANY = Array.from({ length: 4 }, (_, i) => `M${i}`);
const STATUS = {
  final_execution_status: "FINAL",
  status: { SuccessValue: LARGEST },
  transaction: { signer_id: "relayer.testnet", public_key: "ed25519:r", nonce: 1, receiver_id: "payer.testnet", actions: [{ Delegate: { delegate_action: DELEGATE, signature: "ed25519:s" } }], hash: "T" },
  transaction_outcome: outcome("T", "relayer.testnet", { SuccessReceiptId: "R1" }, ["R1"]),
  receipts: [
    receipt("R1", [{ Delegate: { delegate_action: DELEGATE, signature: "ed25519:s" } }]),
    receipt("ON", [call("ft_on_transfer", base64({ sender_id: "payer.testnet", amount: "1", msg: "x".repeat(3_000_000) }))]),
    ...MANY.map((id) => receipt(id, [call("grow", LARGEST)])),
  ],
  receipts_outcome: [
    outcome("R1", "payer.testnet", { SuccessReceiptId: "ON" }, ["ON", ...MANY]),
    outcome("ON", "merchant.testnet", { SuccessValue: base64("1") }, []),
    ...MANY.map((id) => outcome(id, "payer.testnet", { SuccessValue: LARGEST }, [])),
  ],
};

async function serve(): Promise<{ url: string; asked: string[]; sent: () => number }> {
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
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, asked, sent: () => sent };
}

describe("the NEAR reader's answer to a transaction's status", () => {
  it("holds what lcp reads of each receipt and nothing a payer's contract returned or was given, whatever its size", async () => {
    const { url, asked, sent } = await serve();
    const o = await nearReader("near:testnet", url, performance.now() + 30_000).txStatus("T", "relayer.testnet");
    // The exercise: the answer the node sent was past the bound an answer the chain does not size is held to.
    expect(sent()).toBeGreaterThan(10 * NODE_MAX_BYTES);
    expect(JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v)).length).toBeLessThan(10_000);
    expect(o?.status).toBe("FINAL");
    expect(o?.delegate?.actions.map((a) => a?.argsBase64)).toEqual([ARGS, ARGS]);
    expect(o?.receipts.map((r) => [r.id, r.executor, r.outcome, r.height, r.value, r.next])).toEqual([
      ["R1", "payer.testnet", "success", 500n, undefined, "ON"],
      ["ON", "merchant.testnet", "success", 500n, base64("1"), undefined],
      ...MANY.map((id) => [id, "payer.testnet", "success", 500n, undefined, undefined]),
    ]);
    expect(o?.receipts[0]?.receiptIds).toEqual(["ON", ...MANY]);
    // Of an `ft_on_transfer`'s arguments, the two members lcp compares with the call's.
    expect(o?.receipts[1]).toMatchObject({ actions: [{ methodName: "ft_on_transfer", argsBase64: base64({ sender_id: "payer.testnet", amount: "1" }) }], outputDataReceivers: [{ dataId: "D", receiverId: "usdc.testnet" }] });
    expect(o?.receipts[2]?.actions).toEqual([{ methodName: "grow", argsBase64: "", gas: 30_000_000_000_000n, deposit: 1n }]);
    expect(asked).toEqual(["EXPERIMENTAL_tx_status", "block"]);
  });

  it("is counted for its fee, the transaction's and each receipt's, whatever its size", async () => {
    const { url } = await serve();
    const near = nearModule({ network: "near:testnet", rpc: url, signer: { getRelayerIds: () => ["relayer.testnet"] } as never });
    expect(await near.fees.charged!({} as never, { transaction: "T", deadline: performance.now() + 30_000 })).toEqual({ fee: 70n, included: true });
  });
});

describe("JSON read in parts", () => {
  const { transaction, receipts_outcome } = STATUS;
  const VALUE = {
    jsonrpc: "2.0",
    result: { status: { SuccessValue: "\\\" ] } é" }, transaction, receipts_outcome: receipts_outcome.slice(0, 2), final_execution_status: "FINAL", none: [], empty: {}, "a\"b": [1, [2, { x: null }], true] },
    id: 1,
  };
  const wanted = (p: readonly string[]): boolean => p[0] === "result" && ((p.length === 2 && ["transaction", "final_execution_status", "a\"b"].includes(p[1]!)) || (p.length === 3 && p[1] === "receipts_outcome"));
  const WANT = [
    ["result.transaction", transaction],
    ["result.receipts_outcome.*", receipts_outcome[0]],
    ["result.receipts_outcome.*", receipts_outcome[1]],
    ["result.final_execution_status", "FINAL"],
    ["result.a\"b", [1, [2, { x: null }], true]],
  ];
  const given = (parts: readonly Uint8Array[]): unknown[] => {
    const out: unknown[] = [];
    const j = new JsonParts(wanted, (path, value) => out.push([path.join("."), value]));
    for (const p of parts) j.push(p);
    j.end();
    return out;
  };

  it("gives each value asked for, however the text is split and spaced, each as it ends", () => {
    for (const text of [JSON.stringify(VALUE), JSON.stringify(VALUE, null, 2)]) {
      const bytes = new TextEncoder().encode(text);
      for (let i = 0; i <= bytes.length; i++) expect(given([bytes.slice(0, i), bytes.slice(i)])).toEqual(WANT);
      expect(given([...bytes].map((b) => Uint8Array.of(b)))).toEqual(WANT);
    }
    const order: string[] = [];
    const j = new JsonParts(wanted, (path) => order.push(path.join(".")));
    const bytes = new TextEncoder().encode(JSON.stringify(VALUE));
    const second = JSON.stringify(VALUE).indexOf('{"id":"ON"');
    j.push(bytes.slice(0, new TextEncoder().encode(JSON.stringify(VALUE).slice(0, second)).length));
    expect(order).toEqual(["result.transaction", "result.receipts_outcome.*"]);
  });

  it("refuses a text that is cut short or is not JSON", () => {
    const bytes = new TextEncoder().encode(JSON.stringify(VALUE));
    for (const i of [0, 1, 20, bytes.length - 1]) expect(() => given([bytes.slice(0, i)])).toThrow("malformed");
    for (const text of ["<html>no</html>]", '{"result":{"transaction":{"a":01}}}', '{"result" 1}', '{"result":}', "{}{}", "[1,2}"]) {
      expect(() => given([new TextEncoder().encode(text)]), text).toThrow("malformed");
    }
  });
});
