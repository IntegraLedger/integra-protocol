// `recover` reads H back from every act `status` reads as carrying H, by the same rule (read-status rules 7 and 27; the
// profile `x402-exact-near-memo`, rule 7). `status` reads the act a transaction holds as its delegate action, where it
// holds one, and otherwise the transaction itself, and that act carries H where one of its calls is a NEP-141 transfer,
// an `ft_transfer` or an `ft_transfer_call`, whose memo is H, whatever other actions it holds, its arguments read up to
// the protocol's own bound on a function call's. `recover` read only a delegate action of one `ft_transfer`, its
// arguments to lcp's 4,096-byte bound on a payment presented: it refused the payer's own transaction
// (`near/not-ft-transfer`), a delegate of several actions (`near/actions`) and an `ft_transfer_call`
// (`near/not-ft-transfer`), and an `ft_transfer_call` whose `msg` takes its arguments past 4,096 bytes, all of which
// `status` reads as carrying H. The transactions are constructed in the shapes of NEAR's RPC (`EXPERIMENTAL_tx_status`;
// https://docs.near.org/api-reference/post-experimental_tx_status, read 2026-12-10), marked so.
import { describe, expect, it } from "vitest";
import { exactNear, type NearReader } from "../src/near.js";
import { ledgerReader, REF, type LedgerJson, type TxJson } from "./read-kit/forms/near.js";

const KEY2 = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
const MEMO = `lcp:sha256:${REF.h}`;
const GAS = "30000000000000";
const args = (o: unknown): string => Buffer.from(JSON.stringify(o), "utf8").toString("base64");
const transfer = { methodName: "ft_transfer", argsBase64: args({ receiver_id: REF.payee, amount: "1000000", memo: MEMO }), gas: GAS, deposit: "1" };
const OPTION = { scheme: "exact", network: REF.network, asset: REF.asset, payTo: REF.payee, amount: "1000000", maxTimeoutSeconds: 60 };

/** The reader over one transaction, `T`, recording each hash `txStatus` is asked for. */
function readerOf(tx: TxJson): { reader: NearReader; asked: string[] } {
  const l: LedgerJson = {
    final: "200000070",
    latest: "200000075",
    key: { final: { nonce: "100", blockHeight: "200000070" }, optimistic: { nonce: "100", blockHeight: "200000075" } },
    changes: [],
    txs: { T: tx },
  };
  const base = ledgerReader(l, REF.payer, REF.publicKey);
  const asked: string[] = [];
  return { reader: { ...base, txStatus: async (hash, signer) => (asked.push(hash), base.txStatus(hash, signer)) }, asked };
}

/** A delegate of the payer's, relayed: the relayer's transaction, the delegate's receipt and the token's. */
function relayed(actions: NonNullable<TxJson["delegate"]>["actions"]): TxJson {
  return {
    status: "FINAL",
    transaction: { signerId: "relayer.testnet", publicKey: RELAYER_KEY, nonce: "1", receiverId: REF.payer, actions: [null] },
    delegate: { senderId: REF.payer, publicKey: KEY2, nonce: "8", maxBlockHeight: "200000090", receiverId: REF.asset, actions },
    receipts: [
      { id: "R-delegate", executor: REF.payer, outcome: "success", height: "200000010" },
      { id: "R-token", executor: REF.asset, outcome: "success", value: "", height: "200000011" },
    ],
  };
}

async function recovered(tx: TxJson): Promise<{ got: unknown; asked: string[] }> {
  const { reader, asked } = readerOf(tx);
  return { got: await exactNear.recover({ network: REF.network, tx: "T", option: OPTION }, reader), asked };
}

describe("recover reads H back from every act status reads as carrying H", () => {
  it("the payer's own transaction, which carries no delegate action: H", async () => {
    const tx: TxJson = {
      status: "FINAL",
      transaction: { signerId: REF.payer, publicKey: KEY2, nonce: "8", receiverId: REF.asset, actions: [transfer] },
      delegate: null,
      receipts: [{ id: "D-token", executor: REF.asset, outcome: "success", value: "", height: "200000010" }],
    };
    expect(await recovered(tx)).toEqual({ got: REF.h, asked: ["T"] });
  });

  it("a delegate of several actions, a storage deposit for the payee then its ft_transfer: H", async () => {
    const deposit = { methodName: "storage_deposit", argsBase64: args({ account_id: REF.payee, registration_only: true }), gas: GAS, deposit: "1250000000000000000000" };
    expect(await recovered(relayed([deposit, transfer]))).toEqual({ got: REF.h, asked: ["T"] });
  });

  it("a delegate whose call is an ft_transfer_call: H", async () => {
    const call = { methodName: "ft_transfer_call", argsBase64: args({ receiver_id: REF.payee, amount: "1000000", memo: MEMO, msg: "" }), gas: GAS, deposit: "1" };
    expect(await recovered(relayed([call]))).toEqual({ got: REF.h, asked: ["T"] });
  });

  it("an ft_transfer_call whose msg takes its arguments past 4,096 bytes, within the protocol's bound: H", async () => {
    const msg = JSON.stringify({ actions: [{ pool_id: 1, token_in: REF.asset, token_out: "wrap.testnet", amount_in: "1000000", min_amount_out: "1" }] }).repeat(40);
    const text = JSON.stringify({ receiver_id: REF.payee, amount: "1000000", memo: MEMO, msg });
    expect(Buffer.byteLength(text)).toBeGreaterThan(4096);
    const call = { methodName: "ft_transfer_call", argsBase64: Buffer.from(text, "utf8").toString("base64"), gas: GAS, deposit: "1" };
    expect(await recovered(relayed([call]))).toEqual({ got: REF.h, asked: ["T"] });
  });
});
