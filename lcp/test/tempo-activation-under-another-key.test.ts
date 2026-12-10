// mpp/subscription/tempo (mpp-session-evm-tempo.md rule 7): the key is the single-use value an activation spends, and
// every act of the payer that meets every test of the act asked about is that act, under whatever single-use value it
// spends (read-status rules 7 and 15). The key authorization presented, for its own key, never lands and its expiry
// passes; the payer's activation of another key carrying H, naming the payee as its one recipient, landed. The read
// named that activation an act of another kind and answered as if no act had landed. On the live Moderato activation,
// row "L2" of vectors/mpp-subscription-tempo.json (read from https://rpc.moderato.tempo.xyz on 2026-09-25), on a
// constructed ledger (test/eip155-tempo-mpp-tempo-ledger.ts).
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import type { EvmLog } from "../src/evm.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { carriedKeyAuthorization } from "../src/internal/tempo-envelope.js";
import { subscriptionTempo, type SessionRef } from "../src/mpp.js";
import { ACCOUNT_KEYCHAIN, KEY_AUTHORIZATION_WITNESS_TOPIC } from "../src/tempo.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { issuedAt } from "./evm-blocks.js";

const V = JSON.parse(readFileSync(new URL("../vectors/mpp-subscription-tempo.json", import.meta.url), "utf8"));
const LIVE = V["L2"] as { raw: Hex; receipt: { blockNumber: string; logs: EvmLog[] }; transferTo: Hex; transferToken: Hex; expectSettled: { transaction: Hex } };
const TX = LIVE.expectSettled.transaction;
const BLOCK = BigInt(LIVE.receipt.blockNumber);
const carried = carriedKeyAuthorization(new Uint8Array(Buffer.from(LIVE.raw.slice(2), "hex"))) as Hex;
const witness = LIVE.receipt.logs[0]!;
const account = `0x${witness.topics[1]!.slice(26)}` as Hex;
const HEADS = { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n };
const timestamp = (b: bigint): bigint => 1_800_000_000n + b;
/** The key the challenge issued, which the payer never activated. */
const ISSUED = "0x4444444444444444444444444444444444444444" as Hex;

describe("mpp/subscription/tempo: the issued key's authorization never lands; the payer's activation of another key carrying H to the payee landed", () => {
  it("settles on that activation, its own key's slot unconsumed and its expiry passed", async () => {
    expect((readKeyAuthorization(carried) as { keyId: Hex }).keyId.toLowerCase()).not.toBe(ISSUED);
    const reader = tempoLedgerReader({
      network: "eip155:42431",
      heads: HEADS,
      timestamp,
      txs: [{ hash: TX, block: BLOCK, status: 1, from: account, to: null, input: "0x", logs: LIVE.receipt.logs, raw: LIVE.raw }],
    });
    const ref: SessionRef = {
      network: "eip155:42431",
      payee: LIVE.transferTo,
      bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: witness.topics[2]! as never },
      accessKey: { keyId: ISSUED, token: LIVE.transferToken, to: `0x${"00".repeat(32)}`, expiry: (timestamp(HEADS.finalized) - 1n).toString() },
      payer: account,
      // The key authorization presented: one for the issued key, which is not the landed one.
      signed: `0x${"11".repeat(32)}`,
    };
    expect(await subscriptionTempo.status(issuedAt(ref as never, BLOCK - 100n), reader as never, { act: "payment", finality: "finalized" })).toMatchObject({
      state: "settled",
      transaction: TX,
      position: BLOCK,
      finality: "finalized",
      presented: "no",
      signer: account,
      named: LIVE.transferTo,
      foreign: [],
    });
    // The issued key's slot was read at the heads, and the search read the witness logs carrying H.
    expect(reader.calls).toEqual(expect.arrayContaining(["call", "logs"]));
    expect(keccak256(carried)).not.toBe(ref.signed);
  });
});
