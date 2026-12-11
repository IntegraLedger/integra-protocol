// x402-exact-hedera.md, rules 10 and 14, and read-status rule 9: an act of the payer carrying H that names the payee's
// account is the act asked about, whatever asset it moved. The read took a Hedera entry's parties from its `transfers`
// and `token_transfers` alone, so a crypto transfer that moved an NFT from the payer to the payee, carrying H, debited
// no account and credited none: it was no act, and the payment read pending.
//
// The entry is fixtures/hedera-nft-mainnet.json, a real mainnet crypto transfer of serial 77 of the NFT 0.0.10981424
// from 0.0.1252706, which paid its fee, to 0.0.9360394, its `transfers` the fee alone; its memo, empty, is made H's LCP
// string, the one member edited, and it is the entry the lookup by its id answers. The read is given no position, and
// the entry under the id decides it.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { executorStatus, hederaIdDigest, hederaStatus, type HederaReader, type HederaRef, type MirrorEntry } from "../src/hedera.js";
import { blockEndingAt, NO_WALK } from "./hedera-blocks.js";

const F = JSON.parse(readFileSync(new URL("./fixtures/hedera-nft-mainnet.json", import.meta.url), "utf8")) as { entry: MirrorEntry };
const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-hedera.json", import.meta.url), "utf8"));
const ID = "0.0.1252706-1796890735-110114310";
const NFT = "0.0.10981424/77";

/** The reference of a payment under the entry's id, from 0.0.1252706 to 0.0.9360394, carrying H. */
const REF: HederaRef = {
  network: "hedera:mainnet",
  transactionId: ID,
  validStart: "1796890735.110114310",
  validDuration: 120,
  expectMemo: V.V1.expectMemo,
  payer: "0.0.1252706",
  payee: "0.0.9360394",
  presented: { nodes: ["0.0.9"], maxFee: "100000000", transfer: { hbar: [], tokens: [] } },
};

/** A mirror whose lookup by the id answers the entry, holding every record, with no witness for a listing. */
const mirror = (entry: MirrorEntry): HederaReader => ({
  network: "hedera:mainnet",
  transactions: async () => [entry],
  newestBlock: async () => blockEndingAt("1796891028.429303312"),
  ...NO_WALK,
  oldest: async () => "archival",
  created: async () => [],
  newest: async () => [],
  accountTransactions: async () => ({ transactions: [], next: null }),
});

it("the recorded entry moves the serial from the account that paid the fee to another, its transfers the fee alone", () => {
  expect(F.entry).toMatchObject({ transaction_id: ID, result: "SUCCESS", memo_base64: "", token_transfers: [] });
  expect(F.entry.nft_transfers).toEqual([
    { is_approval: false, receiver_account_id: "0.0.9360394", sender_account_id: "0.0.1252706", serial_number: 77, token_id: "0.0.10981424" },
  ]);
});

it("the payer's crypto transfer of an NFT to the payee, carrying H: settled, the serial what moved", async () => {
  const carrying = { ...F.entry, memo_base64: Buffer.from(V.V1.expectMemo, "utf8").toString("base64") };
  expect(await hederaStatus(REF, mirror(carrying), { act: "payment", finality: "consensus" })).toMatchObject({
    state: "settled",
    transaction: ID,
    signer: "0.0.1252706",
    moved: [{ asset: NFT, amount: "1", to: "0.0.9360394", transaction: ID, place: `${NFT}/0.0.9360394` }],
  });
});

// The transfer-executor reads the transaction the facilitator names, its parties from the same rows: an NFT the payer
// the reference records moved to the payee is what moved, where its rows debited no account and credited none before. Its
// agreement settled by a constructed block that ends before it.
it("the transfer-executor's read of the recorded entry, unedited, named by the facilitator: the payer moved the serial to the payee: settled", async () => {
  const ref = { network: "hedera:mainnet" as const, asset: "0.0.10981424", payee: "0.0.9360394", idDigest: await hederaIdDigest("0.0.1252706"), settleBy: 1796890855, transaction: ID, agreement: { position: { number: 7n, hash: `0x${"ab".repeat(48)}` as const } } };
  const reader: HederaReader = { ...mirror(F.entry), blocks: async () => [{ ...blockEndingAt("1796890700.000000000", 7), hash: ref.agreement.position.hash }] };
  expect(await executorStatus(ref, reader, { act: "payment", finality: "consensus" })).toMatchObject({
    state: "settled",
    transaction: ID,
    signer: "0.0.1252706",
    moved: [{ asset: NFT, amount: "1", to: "0.0.9360394", transaction: ID, place: `${NFT}/0.0.9360394` }],
  });
});
