// mpp/charge/tempo/split-memo (profile rule 10): every act of the payer that meets every test of the act asked about is
// that act, under whatever nonce it spends (read-status rules 7 and 15). The payment presented never lands and its
// value lapses; the payer's charge under another nonce, carrying H to the payee, landed. The read settled on neither,
// treating that charge as a second act of the payer that decides nothing, and answered as if no act had landed. On a
// constructed ledger (test/eip155-tempo-mpp-tempo-ledger.ts), one block a second; the transactions are stock `mppx`
// 0.22.10's, signed through the vectors' oracle (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published
// development key #0 as the payer, under a challenge lcp's `advertise` placed; their receipts carry the `Transfer` and
// `TransferWithMemo` logs a TIP-20 `transferWithMemo` call emits, written here.
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import type { EvmLog } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { tempoSplitMemo, type TempoSplitRef } from "../src/mpp-tempo.js";
import { TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import type { LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/** A Tempo pull charge challenge to the payee, as lcp's `advertise` places it. */
function placed(): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: ["pull"] } }),
  } as WireChallenge;
  const out = tempoSplitMemo.advertise([offer] as never, H as never, "https://seller.example/atr", offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The logs the stock client's transaction emits: the primary with its attribution memo, then H's split. */
function paidLogs(raw: Hex): EvmLog[] {
  const primary = viemRead(raw).calls[0]!.data;
  const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
  const transfer = (amount: bigint, memo: Hex): EvmLog[] => [
    { address: CURRENCY, topics: [TRANSFER_TOPIC, word(PAYER), word(PAYEE)], data: uint(amount) },
    { address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), word(PAYEE), memo], data: uint(amount) },
  ];
  return [...transfer(9999n, attribution), ...transfer(1n, H)];
}

describe("mpp/charge/tempo/split-memo: the payment presented never lands; the payer's charge under another nonce, carrying H, landed", () => {
  it("settles on that charge, presented no, once the presented value has lapsed unused", async () => {
    const presented = await mppxPays(placed(), "pull", NOW, DEV_KEY);
    const retry = await mppxPays(placed(), "pull", NOW + 30, DEV_KEY);
    const ref = await tempoSplitMemo.reference(presented.credential as never, placed() as never);
    if ("refused" in ref) throw new Error(ref.code);
    const raw = retry.credential.payload["signature"] as Hex;
    const landed: LedgerTx = { hash: keccak256(raw), block: 20n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: paidLogs(raw), raw };
    // The final head, block 100, is past the presented transaction's validBefore: its value is read at the last block
    // below it, unconsumed there.
    expect(BigInt(NOW) + 100n).toBeGreaterThan(BigInt((ref as TempoSplitRef).validBefore!));
    const reader = tempoLedgerReader({
      network: "eip155:42431",
      heads: { latest: 100n, safe: 100n, finalized: 100n },
      txs: [landed],
      timestamp: (b) => BigInt(NOW) + b,
    });
    expect(await tempoSplitMemo.status(ref as TempoSplitRef, reader, { act: "payment", finality: "finalized" })).toMatchObject({
      state: "settled",
      transaction: keccak256(raw),
      position: 20n,
      finality: "finalized",
      presented: "no",
      foreign: [],
    });
    // The value was read below the head and the search read the charge's log.
    expect(reader.calls).toContain("storageAt");
    expect(reader.calls).toContain("logs");
  });
});
