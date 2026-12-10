// An `ft_transfer_call` that is not its receipt's last action. nearcore runs a receipt's actions in order, and the
// receipt's result is its last action's (nearcore `runtime/runtime/src/lib.rs`, `ActionReceiptResult::merge` and
// `apply_action_receipt`, at d253fc92): the outcome of the token's receipt states nothing of an earlier call. Its chain
// still runs: the call's promises are receipts the token's receipt made, listed, in the order it made them, in that
// receipt's outcome's `receipt_ids`; the receiver's `ft_on_transfer` names, among its `output_data_receivers`, the data
// the token's `ft_resolve_transfer` callback takes as an input (`input_data_ids`); and the callback's own outcome is
// what NEP-141 has the chain resolve with, "how many total tokens were spent by sender_id" (near/NEPs
// `neps/nep-0141.md`). `EXPERIMENTAL_tx_status` answers each executed receipt's outcome and each such receipt with its
// actions (https://docs.near.org/api-reference/post-experimental_tx_status, read 2026-12-10). The read named such an act
// as an item it could not decode, so a payment carrying H to the payee that way was never settled; it is the act,
// `settled`, its `ft_transfer_call` moving what its callback returned, `partial`. The transaction is constructed in the
// shapes of NEAR's RPC, marked so.
import { describe, expect, it } from "vitest";
import { exactNear, type NearOutcome, type NearReader } from "../src/near.js";
import { ledgerReader, REF, type LedgerJson } from "./read-kit/forms/near.js";

const KEY2 = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
const MEMO = `lcp:sha256:${REF.h}`;
const GAS = 30_000_000_000_000n;
const AT = "200000010";
const FEE = "fees.testnet";
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o), "utf8").toString("base64");

/**
 * The payer's delegate, relayed: an `ft_transfer_call` of 1000000 to the payee carrying H, then an `ft_transfer` of 1 to
 * another account, its receipt's last action. The token's receipt returned the last action's result, nothing, and made
 * the call's two promises: the payee's `ft_on_transfer`, which left 400000 unused, and the token's
 * `ft_resolve_transfer`, which refunded it and returned what the sender spent, "600000".
 */
const OUTCOME: NearOutcome = {
  status: "FINAL",
  transaction: { signerId: "relayer.testnet", publicKey: RELAYER_KEY, nonce: 1n, receiverId: REF.payer, actions: [null] },
  delegate: {
    senderId: REF.payer,
    publicKey: KEY2,
    nonce: 8n,
    maxBlockHeight: 200000090n,
    receiverId: REF.asset,
    actions: [
      { methodName: "ft_transfer_call", argsBase64: b64({ receiver_id: REF.payee, amount: "1000000", memo: MEMO, msg: "" }), gas: GAS, deposit: 1n },
      { methodName: "ft_transfer", argsBase64: b64({ receiver_id: FEE, amount: "1" }), gas: GAS, deposit: 1n },
    ],
  },
  receipts: [
    { id: "R-delegate", executor: REF.payer, outcome: "success", height: BigInt(AT), value: "", receiptIds: ["R-token"] },
    { id: "R-token", executor: REF.asset, outcome: "success", height: 200000011n, value: "", receiptIds: ["R-on", "R-resolve"], actions: [null, null] },
    {
      id: "R-on",
      executor: REF.payee,
      outcome: "success",
      height: 200000012n,
      value: b64("400000"),
      receiptIds: [],
      actions: [{ methodName: "ft_on_transfer", argsBase64: b64({ sender_id: REF.payer, amount: "1000000", msg: "" }), gas: GAS, deposit: 0n }],
      inputDataIds: [],
      outputDataReceivers: [{ dataId: "D-on", receiverId: REF.asset }],
    },
    {
      id: "R-resolve",
      executor: REF.asset,
      outcome: "success",
      height: 200000013n,
      value: b64("600000"),
      receiptIds: [],
      actions: [{ methodName: "ft_resolve_transfer", argsBase64: b64({ sender_id: REF.payer, receiver_id: REF.payee, amount: "1000000" }), gas: GAS, deposit: 0n }],
      inputDataIds: ["D-on"],
      outputDataReceivers: [],
    },
  ],
};

async function read(outcome: NearOutcome): Promise<{ answer: unknown; asked: string[] }> {
  const l: LedgerJson = {
    final: "200000070",
    latest: "200000075",
    key: { final: { nonce: "100", blockHeight: "200000070" }, optimistic: { nonce: "100", blockHeight: "200000075" } },
    changes: [{ account: REF.payer, height: AT, publicKey: KEY2, nonce: "8", transaction: { hash: "C2", signer: "relayer.testnet" } }],
    txs: {},
  };
  const base = ledgerReader(l, REF.payer, REF.publicKey);
  const asked: string[] = [];
  const reader: NearReader = { ...base, txStatus: async (hash) => (asked.push(hash), hash === "C2" ? outcome : null) };
  return { answer: await exactNear.status(REF, reader, { act: "payment", finality: "final", after: 200000000n }), asked };
}

describe("an ft_transfer_call that is not its receipt's last action", () => {
  it("is the act, settled, moving what its ft_resolve_transfer returned, partial", async () => {
    const { answer, asked } = await read(OUTCOME);
    expect(asked).toEqual(["C2"]);
    expect(answer).toEqual({
      state: "settled",
      transaction: "C2",
      position: BigInt(AT),
      finality: "final",
      presented: "no",
      signer: REF.payer,
      authority: KEY2,
      foreign: [],
      moved: [
        { asset: REF.asset, amount: "600000", to: REF.payee, partial: true, transaction: "C2", place: "R-token:0" },
        { asset: REF.asset, amount: "1", to: FEE, transaction: "C2", place: "R-token:1" },
      ],
    });
  });

  it("is below the mark while its callback has not run", async () => {
    const pending: NearOutcome = { ...OUTCOME, status: "EXECUTED", receipts: OUTCOME.receipts.filter((r) => r.id !== "R-resolve") };
    const { answer, asked } = await read(pending);
    expect(asked).toEqual(["C2"]);
    expect(answer).toMatchObject({ state: "pending", reason: "below-mark", transaction: "C2" });
  });
});
