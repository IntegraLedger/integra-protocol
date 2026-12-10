// Gas keys (NEP-611, nearcore 2.13.0) as the RPC answers their acts. First, a gas key's nonce change among an account's
// access-key changes. nearcore stores a gas key's nonces under the account's
// access-key prefix (core/primitives/src/trie_key.rs, `TrieKey::GasKeyNonce`, "Stored under `col::ACCESS_KEY`"), so the
// RPC's `changes` with `all_access_key_changes` answers each as a `gas_key_nonce_update`, its `change` holding the
// account, the key, the nonce index and the nonce, with no `access_key` (core/primitives/src/views.rs,
// `StateChangeValueView::GasKeyNonceUpdate`). The reader read every change's nonce from `access_key`, so it refused that
// answer as malformed: the range read failed at that block on every call, and the payer's account, once it used a gas
// key, could never be searched past it. Second, a `DelegateV2` action, the meta transaction a gas key or an access key
// signs with a nonce that names its index (core/primitives/src/views.rs, `ActionView::DelegateV2`, its `delegate_action`
// the `V2` of `VersionedDelegateActionPayload`, its `nonce` a `TransactionNonce`, core/primitives/src/action/delegate.rs
// and transaction.rs): the reader read only a `Delegate` action, so a payer's act relayed as a `DelegateV2` was read as
// carrying no delegate action, and never as the act. The node here answers in those documented shapes, a constructed
// fixture.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { nearReader } from "../src/modules/near/index.js";

const ACCOUNT = "payer.testnet";
const GAS_KEY = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const TX = "9h7gq1tCuBVTp1tZ8bQ6fnA6jEZXdQ3JDKnQ6Wq3dXn5";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
const ARGS = Buffer.from(JSON.stringify({ receiver_id: "merchant.testnet", amount: "1000000", memo: "lcp:sha256:0x00" })).toString("base64");

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

/** A node holding blocks 100 to 110, whose one access-key change, at 102, is a gas key's nonce, each call recorded. */
async function node(asked: string[]): Promise<string> {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: Record<string, unknown> };
      asked.push(`${method} ${String(params["block_id"] ?? "")}`.trim());
      const change = {
        type: "gas_key_nonce_update",
        cause: { type: "transaction_processing", tx_hash: TX },
        change: { account_id: ACCOUNT, public_key: GAS_KEY, index: 3, nonce: 102000000000004 },
      };
      const delegate = {
        sender_id: ACCOUNT,
        receiver_id: "usdc.testnet",
        actions: [{ FunctionCall: { method_name: "ft_transfer", args: ARGS, gas: 30000000000000, deposit: "1" } }],
        nonce: { GasKeyNonce: { nonce: 102000000000005, nonce_index: 3 } },
        max_block_height: 200,
        public_key: GAS_KEY,
      };
      const status = {
        final_execution_status: "FINAL",
        transaction: { signer_id: "relayer.testnet", public_key: RELAYER_KEY, nonce: 1, receiver_id: ACCOUNT, actions: [{ DelegateV2: { delegate_action: { V2: delegate }, signature: "ed25519:1" } }] },
        receipts_outcome: [],
      };
      const answer =
        method === "EXPERIMENTAL_tx_status"
          ? { result: status }
          : method === "status"
          ? { result: { sync_info: { earliest_block_height: 100, latest_block_height: 110 } } }
          : method === "EXPERIMENTAL_changes"
            ? { result: { block_hash: `B${String(params["block_id"])}`, changes: params["block_id"] === 102 ? [change] : [] } }
            : { error: { name: "REQUEST_VALIDATION_ERROR", cause: { name: "METHOD_NOT_FOUND", info: {} } } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("the NEAR reader over a gas key's acts", () => {
  it("reads the change as a change of that key, its nonce and its transaction, and reads on", async () => {
    const asked: string[] = [];
    const reader = nearReader("near:testnet", await node(asked), performance.now() + 10_000);
    expect(await reader.accountKeyChanges(ACCOUNT, 101n, 103n)).toEqual({
      changes: [{ height: 102n, publicKey: GAS_KEY, nonce: 102000000000004n, transaction: { hash: TX, signer: ACCOUNT } }],
      through: 103n,
    });
    expect(asked).toEqual(["EXPERIMENTAL_changes 101", "EXPERIMENTAL_changes 102", "EXPERIMENTAL_changes 103"]);
  });

  it("reads a DelegateV2 action as the transaction's delegate action, its nonce the one its TransactionNonce names", async () => {
    const asked: string[] = [];
    const reader = nearReader("near:testnet", await node(asked), performance.now() + 10_000);
    const o = await reader.txStatus(TX, "relayer.testnet");
    expect(o?.delegate).toEqual({
      senderId: ACCOUNT,
      publicKey: GAS_KEY,
      nonce: 102000000000005n,
      maxBlockHeight: 200n,
      receiverId: "usdc.testnet",
      actions: [{ methodName: "ft_transfer", argsBase64: ARGS, gas: 30000000000000n, deposit: 1n }],
    });
    expect(asked).toEqual(["EXPERIMENTAL_tx_status"]);
  });
});
