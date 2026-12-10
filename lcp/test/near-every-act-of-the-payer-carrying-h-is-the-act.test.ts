// Every act of the payer carrying H to the payee is the act (read-status rule 7), and a NEP-366 delegate action of one
// `ft_transfer` is not the only one NEAR runs. The read classified a transaction only through the delegate action it
// carried: the payer's own transaction, which carries none, was never read as an act; a delegate whose call was an
// `ft_transfer_call`, or that held several actions, was read as an act of another kind. Each carries H in the memo of a
// NEP-141 transfer to the payee, signed by the payer, and the runtime ran it, so each is the act, `settled`, `presented`
// `no`. An `ft_transfer_call` delivers what NEP-141 has its chain resolve with, the amount the sender spent once
// `ft_resolve_transfer` refunded what the receiver did not use, read from the token receipt's result; its transfer is
// `partial`. The transactions are constructed in the shapes of NEAR's RPC (`EXPERIMENTAL_tx_status`, `changes`;
// https://docs.near.org/api-reference/, read 2026-12-10), marked so.
import { describe, expect, it } from "vitest";
import { exactNear, type NearReader } from "../src/near.js";
import { ledgerReader, REF, type LedgerJson, type TxJson } from "./read-kit/forms/near.js";

const KEY2 = "ed25519:8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const RELAYER_KEY = "ed25519:2BbmuXbcj1xQTtcM3VdTm9X7RGD6MEB5D5h8ZfdiD5dC";
const MEMO = `lcp:sha256:${REF.h}`;
const GAS = "30000000000000";
const AT = "200000010";
const args = (o: unknown): string => Buffer.from(JSON.stringify(o), "utf8").toString("base64");
const transfer = { methodName: "ft_transfer", argsBase64: args({ receiver_id: REF.payee, amount: "1000000", memo: MEMO }), gas: GAS, deposit: "1" };

/**
 * The key the payer presented the payment under unused at a final block past `max_block_height`, and one change of the
 * payer's second key at `AT`, made by `tx`: the search for H decides, and finds it.
 */
function ledgerOf(hash: string, tx: TxJson, signer: string): LedgerJson {
  return {
    final: "200000070",
    latest: "200000075",
    key: { final: { nonce: "100", blockHeight: "200000070" }, optimistic: { nonce: "100", blockHeight: "200000075" } },
    changes: [{ account: REF.payer, height: AT, publicKey: KEY2, nonce: "8", transaction: { hash, signer } }],
    txs: { [hash]: tx },
  };
}

/** A delegate of the payer's second key, relayed: the relayer's transaction, the delegate's receipt and the token's. */
function relayed(actions: NonNullable<TxJson["delegate"]>["actions"], token: TxJson["receipts"]): TxJson {
  return {
    status: "FINAL",
    transaction: { signerId: "relayer.testnet", publicKey: RELAYER_KEY, nonce: "1", receiverId: REF.payer, actions: [null] },
    delegate: { senderId: REF.payer, publicKey: KEY2, nonce: "8", maxBlockHeight: "200000090", receiverId: REF.asset, actions },
    receipts: [{ id: "R-delegate", executor: REF.payer, outcome: "success", height: AT }, ...token],
  };
}

async function read(l: LedgerJson): Promise<{ answer: unknown; asked: string[] }> {
  const base = ledgerReader(l, REF.payer, REF.publicKey);
  const asked: string[] = [];
  const reader: NearReader = { ...base, txStatus: async (hash, signer) => (asked.push(hash), base.txStatus(hash, signer)) };
  return { answer: await exactNear.status(REF, reader, { act: "payment", finality: "final", after: 200000000n }), asked };
}

const settledOn = (hash: string, authority: string, moved: object[]) => ({
  state: "settled",
  transaction: hash,
  position: BigInt(AT),
  finality: "final",
  presented: "no",
  signer: REF.payer,
  authority,
  foreign: [],
  moved,
});

describe("every act of the payer carrying H to the payee is the act, under any instrument", () => {
  it("the payer's own transaction, which carries no delegate action, signed with another key: settled", async () => {
    const tx: TxJson = {
      status: "FINAL",
      transaction: { signerId: REF.payer, publicKey: KEY2, nonce: "8", receiverId: REF.asset, actions: [transfer] },
      delegate: null,
      receipts: [{ id: "D-token", executor: REF.asset, outcome: "success", value: "", height: AT }],
    };
    const { answer, asked } = await read(ledgerOf("D1", tx, REF.payer));
    expect(asked).toEqual(["D1"]);
    expect(answer).toEqual(
      settledOn("D1", KEY2, [{ asset: REF.asset, amount: "1000000", to: REF.payee, transaction: "D1", place: "D-token:0" }]),
    );
  });

  it("a delegate whose call is an ft_transfer_call: settled, partial, delivering what the chain resolved with", async () => {
    const call = { methodName: "ft_transfer_call", argsBase64: args({ receiver_id: REF.payee, amount: "1000000", memo: MEMO, msg: "" }), gas: GAS, deposit: "1" };
    // The token's receipt returned its chain: the payee's `ft_on_transfer` left 400000 unused, and the token's
    // `ft_resolve_transfer` refunded it and resolved with what the sender spent, "600000" (NEP-141).
    const tx = relayed([call], [
      { id: "R-token", executor: REF.asset, outcome: "success", next: "R-resolve", height: "200000011" },
      { id: "R-on", executor: REF.payee, outcome: "success", value: args("400000"), height: "200000012" },
      { id: "R-resolve", executor: REF.asset, outcome: "success", value: args("600000"), height: "200000013" },
    ]);
    const { answer, asked } = await read(ledgerOf("C1", tx, "relayer.testnet"));
    expect(asked).toEqual(["C1"]);
    expect(answer).toEqual(
      settledOn("C1", KEY2, [{ asset: REF.asset, amount: "600000", to: REF.payee, partial: true, transaction: "C1", place: "R-token:0" }]),
    );
  });

  it("a delegate of several actions, a storage deposit for the payee then its ft_transfer: settled", async () => {
    const deposit = { methodName: "storage_deposit", argsBase64: args({ account_id: REF.payee, registration_only: true }), gas: GAS, deposit: "1250000000000000000000" };
    const tx = relayed([deposit, transfer], [{ id: "R-token", executor: REF.asset, outcome: "success", value: "", height: "200000011" }]);
    const { answer, asked } = await read(ledgerOf("M1", tx, "relayer.testnet"));
    expect(asked).toEqual(["M1"]);
    expect(answer).toEqual(
      settledOn("M1", KEY2, [{ asset: REF.asset, amount: "1000000", to: REF.payee, transaction: "M1", place: "R-token:1" }]),
    );
  });
});
